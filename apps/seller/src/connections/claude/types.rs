use super::{MAX_PENDING_SESSIONS, SESSION_TTL};
use crate::{
    net_policy::AccountNetworkPolicy,
    state::{now, ClaudeOAuthEndpoints},
};
use anyhow::{bail, Context, Result};
use axum::http::{HeaderValue, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, fmt, time::Instant};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Credential {
    pub(crate) refresh_token: String,
    pub(crate) expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) org_id: Option<String>,
    #[serde(default)]
    pub(crate) session_id: String,
}

impl fmt::Debug for Credential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClaudeCredential")
            .field("refresh_token", &"[REDACTED]")
            .field("expires_at", &self.expires_at)
            .field("account_id", &self.account_id)
            .field("email", &self.email)
            .field("org_id", &self.org_id)
            .field("session_id", &self.session_id)
            .finish()
    }
}

impl Credential {
    pub(crate) fn from_tokens(tokens: &Value, previous: Option<&Self>) -> Result<(String, Self)> {
        let access = tokens["access_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("Anthropic 授权响应缺少访问令牌")?;
        HeaderValue::from_str(access).context("Anthropic 授权服务返回了无效访问令牌")?;

        let refresh = tokens["refresh_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                previous
                    .map(|old| old.refresh_token.as_str())
                    .filter(|s| !s.is_empty())
            })
            .context("Anthropic 授权响应缺少刷新令牌，请重新授权")?;

        let expires_in = tokens["expires_in"]
            .as_i64()
            .filter(|&n| n > 0)
            .unwrap_or(28_800);
        let expires_at = now().saturating_add(expires_in);

        let email = tokens["account"]["email_address"]
            .as_str()
            .or_else(|| tokens["account"]["email"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 254)
            .map(str::to_owned)
            .or_else(|| previous.and_then(|old| old.email.clone()));

        let org_id = tokens["organization"]["uuid"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_owned)
            .or_else(|| previous.and_then(|old| old.org_id.clone()));

        let account_id = tokens["account"]["uuid"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_owned)
            .or_else(|| org_id.clone())
            .or_else(|| email.as_deref().map(str::to_ascii_lowercase))
            .or_else(|| {
                asale_client_core::cli_import::jwt_claims(access)
                    .and_then(|c| c["sub"].as_str().map(str::trim).map(str::to_owned))
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| previous.and_then(|old| old.account_id.clone()));

        let session_id = previous
            .map(|old| old.session_id.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        Ok((
            access.to_owned(),
            Self {
                refresh_token: refresh.to_owned(),
                expires_at,
                account_id,
                email,
                org_id,
                session_id,
            },
        ))
    }

    pub(crate) fn effective_session_id(&self) -> String {
        let trimmed = self.session_id.trim();
        if trimmed.is_empty() {
            Uuid::new_v4().to_string()
        } else {
            trimmed.to_owned()
        }
    }
}

#[derive(Clone)]
pub(crate) struct PendingSession {
    pub(crate) session_id: String,
    pub(crate) label: String,
    pub(crate) connection_id: Option<String>,
    pub(crate) code_verifier: String,
    pub(crate) state: String,
    pub(crate) authorize_url: String,
    pub(crate) redirect_uri: String,
    pub(crate) network_policy: AccountNetworkPolicy,
    pub(crate) cat_relay_key: Option<String>,
    pub(crate) endpoints: ClaudeOAuthEndpoints,
    pub(crate) created_at: Instant,
    pub(crate) completing: bool,
    pub(crate) code_redeemed: bool,
}

#[derive(Default)]
pub(crate) struct PendingStore {
    sessions: HashMap<String, PendingSession>,
}

impl PendingStore {
    fn prune_expired(&mut self) {
        self.sessions
            .retain(|_, s| s.completing || s.created_at.elapsed() < SESSION_TTL);
    }

    pub(super) fn insert(&mut self, session: PendingSession) -> Result<()> {
        self.prune_expired();
        if self.sessions.len() >= MAX_PENDING_SESSIONS {
            bail!("当前进行中的 Claude 授权会话过多，请完成或取消后再试");
        }
        self.sessions.insert(session.session_id.clone(), session);
        Ok(())
    }

    pub(super) fn get_active(&mut self, session_id: &str) -> Option<PendingSession> {
        self.prune_expired();
        self.sessions.get(session_id).cloned()
    }

    pub(super) fn claim_complete(
        &mut self,
        session_id: &str,
    ) -> std::result::Result<PendingSession, (StatusCode, &'static str)> {
        self.prune_expired();
        let Some(sess) = self.sessions.get_mut(session_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                "授权会话不存在、已取消或已过期，请重新生成授权链接",
            ));
        };
        if sess.completing {
            return Err((StatusCode::CONFLICT, "授权正在完成，请勿重复提交"));
        }
        if sess.created_at.elapsed() >= SESSION_TTL {
            self.sessions.remove(session_id);
            return Err((StatusCode::GONE, "Claude 授权链接已过期，请重新生成"));
        }
        if sess.code_redeemed {
            self.sessions.remove(session_id);
            return Err((
                StatusCode::GONE,
                "本次授权码已使用，请重新生成新的 Claude 授权链接",
            ));
        }
        sess.completing = true;
        Ok(sess.clone())
    }

    pub(super) fn mark_code_redeemed(&mut self, session_id: &str) {
        if let Some(sess) = self.sessions.get_mut(session_id) {
            sess.code_redeemed = true;
        }
    }

    pub(super) fn release_complete(&mut self, session_id: &str) {
        let should_remove = self
            .sessions
            .get(session_id)
            .is_some_and(|s| s.code_redeemed || s.created_at.elapsed() >= SESSION_TTL);
        if should_remove {
            self.sessions.remove(session_id);
        } else if let Some(sess) = self.sessions.get_mut(session_id) {
            sess.completing = false;
        }
    }

    pub(super) fn consume(&mut self, session_id: &str) -> bool {
        self.sessions.remove(session_id).is_some()
    }

    pub(super) fn is_active(&mut self, session_id: &str) -> bool {
        self.prune_expired();
        self.sessions.contains_key(session_id)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.sessions.len()
    }
}

#[derive(Deserialize)]
pub(crate) struct StartInput {
    pub(crate) label: String,
    #[serde(default, alias = "id")]
    pub(crate) connection_id: Option<String>,
    #[serde(default)]
    pub(crate) network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    pub(crate) cat_relay_key: Option<String>,
    #[serde(default)]
    pub(crate) proxy_url: Option<String>,
    #[serde(default)]
    pub(crate) strict_egress_lock: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct CompleteInput {
    pub(crate) session_id: String,
    pub(crate) code: String,
}

#[derive(Deserialize)]
pub(crate) struct CancelInput {
    pub(crate) session_id: String,
}

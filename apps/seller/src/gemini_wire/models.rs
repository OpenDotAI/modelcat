use super::{response::gemini_error, CAT_GEMINI_SUPPORTED_METHODS, SUPPORTED_METHODS};
use crate::{connections, state::App};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

fn model_descriptor_with_methods(id: &str, methods: &[&str]) -> Value {
    let clean = id.trim_start_matches("models/");
    json!({
        "name": format!("models/{clean}"),
        "baseModelId": clean,
        "displayName": clean,
        "supportedGenerationMethods": methods,
    })
}

fn model_descriptor(id: &str) -> Value {
    model_descriptor_with_methods(id, &SUPPORTED_METHODS)
}

/// `GET /v1beta/models` (or `/r/{scope}/v1beta/models`) — exposes deduplicated raw pooled
/// model names (or bare models within `scope`).
pub async fn list_models(
    State(_app): State<Arc<App>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    if let Some(axum::Extension(route_scope)) = scope {
        let names = match connections::list_scoped_models(&route_scope, Some("gemini")) {
            Ok(list) => list,
            Err(err) => {
                return gemini_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL",
                    format!("Failed to load connections: {err}"),
                );
            }
        };
        if matches!(route_scope, connections::RouteScope::Auto) {
            let local_names: BTreeSet<String> = connections::gemini_connections()
                .unwrap_or_default()
                .into_iter()
                .filter(|c| c.enabled)
                .flat_map(|c| c.models)
                .map(|m| m.trim().trim_start_matches("models/").to_owned())
                .filter(|m| !m.is_empty())
                .collect();
            let models: Vec<Value> = names
                .iter()
                .map(|id| {
                    let methods: &[&str] = if local_names.contains(id) {
                        &SUPPORTED_METHODS
                    } else {
                        &CAT_GEMINI_SUPPORTED_METHODS
                    };
                    model_descriptor_with_methods(id, methods)
                })
                .collect();
            return Json(json!({ "models": models })).into_response();
        }
        let methods: &[&str] = if route_scope.is_cat_scope() {
            &CAT_GEMINI_SUPPORTED_METHODS
        } else {
            &SUPPORTED_METHODS
        };
        let models: Vec<Value> = names
            .iter()
            .map(|id| model_descriptor_with_methods(id, methods))
            .collect();
        return Json(json!({ "models": models })).into_response();
    }
    let conns = match connections::gemini_connections() {
        Ok(list) => list,
        Err(err) => {
            return gemini_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                format!("Failed to load connections: {err}"),
            );
        }
    };
    let mut names = BTreeSet::new();
    for conn in conns.into_iter().filter(|c| c.enabled) {
        for model in conn.models {
            let clean = model.trim().trim_start_matches("models/");
            if !clean.is_empty() {
                names.insert(clean.to_owned());
            }
        }
    }
    let models: Vec<Value> = names.iter().map(|id| model_descriptor(id)).collect();
    Json(json!({ "models": models })).into_response()
}

/// `GET /v1beta/models/:model` (including readable aliases `my/*`, `cat/*`, `pin/*`,
/// scoped `/r/{scope}/v1beta/models/:model`, and legacy `connection/<id>/<hash>`) —
/// returns metadata for a single Gemini-family model.
pub async fn get_model(
    State(_app): State<Arc<App>>,
    Path(params): Path<HashMap<String, String>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    let model = params.get("rest").map(String::as_str).unwrap_or_default();
    let clean = super::strip_gemini_model_prefix(model);
    if clean.is_empty() {
        return gemini_error(StatusCode::NOT_FOUND, "NOT_FOUND", "Model not found");
    }
    let (pinned_id, scoped_display_name) = if let Some(axum::Extension(ref route_scope)) = scope {
        let Some(bare) = route_scope.extract_scoped_bare_model(clean) else {
            return gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            );
        };
        if matches!(route_scope, connections::RouteScope::Auto) {
            match connections::resolve_auto_model_for_gemini(bare, None) {
                Ok(Some(connections::AutoGeminiTarget::LocalPooled(_))) => {
                    return Json(model_descriptor(bare)).into_response();
                }
                Ok(Some(
                    connections::AutoGeminiTarget::CatSelfFree(id)
                    | connections::AutoGeminiTarget::CatMarketPaid(id),
                )) => (Some(id), Some(bare.to_owned())),
                Ok(None) => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!("Model not found: models/{clean}"),
                    );
                }
                Err(err) => {
                    return gemini_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "INTERNAL",
                        format!("Failed to load connections: {err}"),
                    );
                }
            }
        } else {
            match connections::resolve_scoped_gemini_model(route_scope, bare, None) {
                Some(id) => (Some(id), Some(bare.to_owned())),
                None => {
                    return gemini_error(
                        StatusCode::NOT_FOUND,
                        "NOT_FOUND",
                        format!("Model not found: models/{clean}"),
                    );
                }
            }
        }
    } else if connections::is_model_id(clean) {
        (Some(clean.to_owned()), None)
    } else {
        (connections::resolve_readable_alias_gemini(clean, None), None)
    };
    if let Some(pinned_id) = pinned_id {
        if let Ok((conn, cat_model)) = connections::resolve_cat_model(&pinned_id) {
            if conn.enabled && cat_model.wire == "gemini" {
                let advertised_name = scoped_display_name
                    .as_deref()
                    .unwrap_or(&cat_model.model);
                return Json(model_descriptor_with_methods(
                    advertised_name,
                    &CAT_GEMINI_SUPPORTED_METHODS,
                ))
                .into_response();
            }
            return gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            );
        }
        return match connections::resolve_connection_model(&pinned_id) {
            Ok((conn, resolved)) if conn.enabled && conn.protocol.is_gemini_family() => {
                let advertised_name = scoped_display_name.as_deref().unwrap_or(&resolved);
                Json(model_descriptor(advertised_name)).into_response()
            }
            _ => gemini_error(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                format!("Model not found: models/{clean}"),
            ),
        };
    }
    let conns = match connections::gemini_connections() {
        Ok(list) => list,
        Err(err) => {
            return gemini_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                format!("Failed to load connections: {err}"),
            );
        }
    };
    let found = conns.iter().filter(|c| c.enabled).any(|c| {
        c.models
            .iter()
            .any(|m| m.trim().trim_start_matches("models/") == clean)
    }) || connections::select_best_gemini_variant(
        clean,
        conns
            .iter()
            .filter(|c| c.enabled)
            .flat_map(|c| c.models.iter().map(String::as_str)),
        None,
    )
    .is_some();
    if !found {
        return gemini_error(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            format!("Model not found: models/{clean}"),
        );
    }
    Json(model_descriptor(clean)).into_response()
}

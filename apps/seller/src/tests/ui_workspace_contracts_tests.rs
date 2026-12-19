#[test]
fn personal_desktop_webui_excludes_seller_market_and_preserves_personal_capabilities() {
    let default_cfg = crate::config::Config::default();
    assert_eq!(
        default_cfg.name, "ModelCat",
        "Config::default().name must be ModelCat"
    );
    assert!(
        default_cfg.paused,
        "personal client config must default paused=true"
    );
    assert!(
        !default_cfg.private_bridge_paused,
        "personal client config must default private_bridge_paused=false"
    );

    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let navigation_js = include_str!("../../web/navigation.js");
    let vm_html = include_str!("../../web/vm.html");
    let desktop_js = include_str!("../../web/desktop.js");
    let connections_js = include_str!("../../web/connections.js");
    let visuals_js = include_str!("../../web/visuals.js");
    let request_history_js = include_str!("../../web/request-history.js");

    let forbidden_ui_triggers = [
        "申请提现",
        "一键接单",
        "服务节点",
        "卖家钱包",
        "卖家中心",
        "收益与记录",
        "管理收款方式",
        "平台接单",
        "可接单",
        "公开市场",
        "付费池",
        "回退",
        "sing-box",
        "WSS",
        "MSP",
        "仅本人",
        "my/<model>",
        "my/&lt;model&gt;",
        "0 元 Token",
        "window.confirm",
        "window.alert",
        "window.prompt",
    ];
    let assets = [
        ("index.html", index_html),
        ("workspace.js", workspace_js),
        ("navigation.js", navigation_js),
        ("vm.html", vm_html),
        ("desktop.js", desktop_js),
        ("connections.js", connections_js),
        ("visuals.js", visuals_js),
        ("request-history.js", request_history_js),
    ];
    for (name, content) in assets {
        for forbidden in forbidden_ui_triggers {
            assert!(
                !content.contains(forbidden),
                "web asset {name} must not contain retired seller/jargon token {forbidden:?}"
            );
        }
    }

    // Required personal self-use capabilities must remain intact.
    for required in [
        "概览",
        "模型来源",
        "启动器",
        "请求记录",
        "远程访问",
        "不扣 CAT 余额",
        "固定出口",
        "账户余额",
        "可用余额",
    ] {
        assert!(
            index_html.contains(required)
                || workspace_js.contains(required)
                || navigation_js.contains(required),
            "personal client WebUI missing required capability text {required:?}"
        );
    }
    assert!(
        connections_js.contains("'my/'") || connections_js.contains("\"my/\""),
        "connections.js must preserve dynamic my/<model> copy pill helper"
    );
    for required_nav in ["overview", "requests", "models", "egress", "remote", "local", "terminal", "settings", "network"] {
        assert!(
            navigation_js.contains(&format!("id: '{required_nav}'"))
                || navigation_js.contains(&format!("id: \"{required_nav}\"")),
            "navigation.js missing required personal route {required_nav:?}"
        );
    }
    for retired_nav in [
        "id: 'seller'",
        "id: \"seller\"",
        "id: 'billing'",
        "id: \"billing\"",
        "id: 'earnings'",
        "id: \"earnings\"",
    ] {
        assert!(
            !navigation_js.contains(retired_nav),
            "navigation.js must not register retired route {retired_nav:?}"
        );
    }
}

#[test]
fn sidebar_cat_pill_guards_overflow_and_formats_compact_balances() {
    let workspace_css = include_str!("../../web/workspace.css");
    let desktop_js = include_str!("../../web/desktop.js");
    let navigation_js = include_str!("../../web/navigation.js");

    assert!(
        navigation_js.contains("sidebar-footer-row")
            && navigation_js.contains("sidebar-cat-dot")
            && navigation_js.contains("sidebar-cat-label")
            && navigation_js.contains("sidebar-cat-value")
            && navigation_js.contains("sidebar-settings-btn")
            && navigation_js.contains("sidebar-update-dot"),
        "navigation.js must render single-row compact sidebar footer with status dot, label, value, settings icon button, and update dot"
    );
    for dead_symbol in [
        "sidebar-cat-avatar",
        "sidebar-cat-monogram",
        "sidebar-cat-icon",
        "extractSidebarCatMonogram",
    ] {
        assert!(
            !navigation_js.contains(dead_symbol)
                && !desktop_js.contains(dead_symbol)
                && !workspace_css.contains(dead_symbol),
            "dead avatar/monogram symbol {dead_symbol:?} must be completely removed"
        );
    }

    let dot_block = workspace_css
        .split(".sidebar-cat-dot {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-dot");
    for required_rule in [
        "flex-shrink: 0;",
        "border-radius: 999px;",
        "background: transparent;",
    ] {
        assert!(
            dot_block.contains(required_rule),
            ".sidebar-cat-dot missing rule {required_rule:?}"
        );
    }

    let footer_row_block = workspace_css
        .split(".sidebar-footer-row {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-footer-row");
    assert!(
        footer_row_block.contains("flex-wrap: nowrap;")
            && footer_row_block.contains("min-width: 0;"),
        ".sidebar-footer-row must stay single-row without wrapping"
    );

    let label_block = workspace_css
        .split(".sidebar-cat-label {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-label");
    for required_rule in [
        "flex: 1 1 auto;",
        "min-width: 0;",
        "overflow: hidden;",
        "text-overflow: ellipsis;",
        "white-space: nowrap;",
    ] {
        assert!(
            label_block.contains(required_rule),
            ".sidebar-cat-label missing truncation guard {required_rule:?}"
        );
    }

    let value_block = workspace_css
        .split(".sidebar-cat-value {")
        .nth(1)
        .and_then(|rest| rest.split('}').next())
        .expect("workspace.css must define .sidebar-cat-value");
    for required_rule in [
        "flex: 0 0 auto;",
        "flex-shrink: 0;",
        "white-space: nowrap;",
        "font-variant-numeric: tabular-nums;",
    ] {
        assert!(
            value_block.contains(required_rule),
            ".sidebar-cat-value missing unclipped balance rule {required_rule:?}"
        );
    }

    let compact_fn = desktop_js
        .split("function formatCompactCatBalance(")
        .nth(1)
        .and_then(|rest| {
            rest.split_once("\n  }\n")
                .or_else(|| rest.split_once("\n}\n"))
                .map(|(body, _)| body)
        })
        .expect("desktop.js must define formatCompactCatBalance");
    assert!(
        compact_fn.contains("abs < 1000") || compact_fn.contains("abs < 1e3"),
        "formatCompactCatBalance must compact balances >= 1000 to prevent overflow in compact footer"
    );
    for suffix in ["K", "M", "B", "T"] {
        assert!(
            compact_fn.contains(&format!("suffix: '{suffix}'"))
                || compact_fn.contains(&format!("suffix: \"{suffix}\"")),
            "formatCompactCatBalance must compact large balances with suffix {suffix}"
        );
    }

    let pill_fn = desktop_js
        .split("function renderSidebarCatPill()")
        .nth(1)
        .and_then(|rest| {
            rest.split_once("\n  }\n")
                .or_else(|| rest.split_once("\n}\n"))
                .map(|(body, _)| body)
        })
        .expect("desktop.js must define renderSidebarCatPill");
    assert!(
        pill_fn.contains("summary.display_name"),
        "renderSidebarCatPill must propagate summary.display_name"
    );
    assert!(
        pill_fn.contains("cleanName || \"CAT\"") || pill_fn.contains("cleanName || 'CAT'"),
        "renderSidebarCatPill must fall back to 'CAT' when display_name is absent"
    );
    assert!(
        pill_fn.contains("pill.title = detailLabel;"),
        "connected sidebar balance pill must expose full exact balance in title"
    );
    assert!(
        pill_fn.contains("formatHostCatBalanceAmount(eff, currency)"),
        "connected sidebar balance pill tooltip must format exact balance"
    );
    assert!(
        !workspace_css.contains(".cat-model-badge + .cat-model-badge::before"),
        "expanded CAT model badges must use clean gap spacing without middle-dot pseudo-elements"
    );
    let connections_js = include_str!("../../web/connections.js");
    assert!(
        !connections_js.contains("$0 Token（仅流量费）"),
        "expanded CAT self-free model rows must omit repetitive '$0 Token（仅流量费）' copy"
    );
}

#[test]
fn ia_egress_top_level_and_client_debug_in_models() {
    let navigation_js = include_str!("../../web/navigation.js");
    let vm_html = include_str!("../../web/vm.html");
    let desktop_js = include_str!("../../web/desktop.js");
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let request_history_js = include_str!("../../web/request-history.js");
    let workspace_css = include_str!("../../web/workspace.css");
    let embedded_terminal_rs = concat!(
        include_str!("../embedded_terminal/mod.rs"),
        include_str!("../embedded_terminal/types.rs"),
        include_str!("../embedded_terminal/mode_state.rs"),
        include_str!("../embedded_terminal/scrollback.rs"),
        include_str!("../embedded_terminal/state_detect.rs"),
        include_str!("../embedded_terminal/ansi.rs"),
        include_str!("../embedded_terminal/session.rs"),
        include_str!("../embedded_terminal/manager.rs"),
        include_str!("../embedded_terminal/pty_command.rs"),
        include_str!("../embedded_terminal/proxy.rs"),
    );
    let control_rs = concat!(
        include_str!("../control/mod.rs"),
        include_str!("../control/accounts_api.rs"),
        include_str!("../control/assets.rs"),
        include_str!("../control/auth.rs"),
        include_str!("../control/bridge_api.rs"),
        include_str!("../control/cat_api.rs"),
        include_str!("../control/cat_check_api.rs"),
        include_str!("../control/launcher_api.rs"),
        include_str!("../control/local_router.rs"),
        include_str!("../control/status.rs"),
        include_str!("../control/terminal_api.rs"),
        include_str!("../control/terminal_clipboard.rs"),
        include_str!("../control/terminal_files.rs"),
        include_str!("../control/terminal_ws.rs"),
    );

    // 1. Sidebar groups & order: 运行 -> 工作台 (模型来源 -> 启动器 -> 终端) -> 网络 (固定出口)
    let idx_group_run = navigation_js
        .find("['run', '运行']")
        .or_else(|| navigation_js.find("[\"run\", \"运行\"]"))
        .expect("navigation.js missing run group");
    let idx_group_models = navigation_js
        .find("['models', '工作台']")
        .or_else(|| navigation_js.find("[\"models\", \"工作台\"]"))
        .expect("navigation.js missing models group");
    let idx_group_network = navigation_js
        .find("['network', '网络']")
        .or_else(|| navigation_js.find("[\"network\", \"网络\"]"))
        .expect("navigation.js missing network group");
    assert!(
        idx_group_run < idx_group_models && idx_group_models < idx_group_network,
        "sidebar group definitions must be ordered 运行 -> 工作台 -> 网络"
    );

    let idx_models = navigation_js
        .find("id: 'models'")
        .or_else(|| navigation_js.find("id: \"models\""))
        .expect("navigation.js missing models");
    let idx_local = navigation_js
        .find("id: 'local'")
        .or_else(|| navigation_js.find("id: \"local\""))
        .expect("navigation.js missing local");
    let idx_terminal = navigation_js
        .find("id: 'terminal'")
        .or_else(|| navigation_js.find("id: \"terminal\""))
        .expect("navigation.js missing terminal");
    let idx_egress = navigation_js
        .find("{ id: 'egress', group: 'network', label: '固定出口', icon: 'shield', host: desktop }")
        .or_else(|| {
            navigation_js.find(
                "{ id: \"egress\", group: \"network\", label: \"固定出口\", icon: \"shield\", host: desktop }",
            )
        })
        .expect("navigation.js missing top-level egress nav item in network group");
    let idx_remote = navigation_js
        .find("{ id: 'remote', group: 'network', label: '远程访问', icon: 'network', host: desktop }")
        .or_else(|| {
            navigation_js.find(
                "{ id: \"remote\", group: \"network\", label: \"远程访问\", icon: \"network\", host: desktop }",
            )
        })
        .expect("navigation.js missing top-level remote nav item in network group");
    assert!(
        idx_models < idx_local && idx_local < idx_terminal && idx_terminal < idx_egress && idx_egress < idx_remote,
        "sidebar order must place 工作台 (模型来源 -> 启动器 -> 终端) before 网络 (固定出口 -> 远程访问)"
    );

    // 2. Host desktop shell (vm.html): #host-egress-panel inside #egress, #host-cat-bridge-card inside #remote, and 3-tab #settings
    let egress_pane = vm_html
        .split("<div id=\"egress\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<div id=\"remote\" hidden>").next())
        .expect("vm.html must contain top-level #egress pane before #remote");
    assert!(
        egress_pane.contains("id=\"host-egress-panel\""),
        "vm.html #egress pane must host unified single-card #host-egress-panel"
    );
    assert!(
        egress_pane.contains("id=\"host-egress-proxy-row\"")
            && !egress_pane.contains("id=\"host-egress-proxy-panel\""),
        "vm.html #egress pane must merge local proxy into #host-egress-panel without a redundant second card"
    );
    assert!(
        egress_pane.contains("id=\"host-egress-scope-panel\"")
            && egress_pane.contains("id=\"host-egress-terminal-default\"")
            && egress_pane.contains("id=\"host-egress-goto-models\""),
        "vm.html #egress pane must include 使用范围 card with global terminal default switch and 模型来源 link"
    );
    assert!(
        !index_html.contains("id=\"cat-egress-proxy-panel\"")
            && index_html.contains("id=\"cat-egress-proxy-row\"")
            && index_html.contains("id=\"cat-egress-scope-panel\"")
            && index_html.contains("id=\"cat-egress-terminal-default\"")
            && !index_html.contains("id=\"launcher-embedded-proxy-box\"")
            && !index_html.contains("id=\"term-ql-proxy-box\"")
            && index_html.contains("id=\"term-proxy-popover\""),
        "index.html must consolidate fixed-egress toggle onto egress page and expose clickable terminal proxy popover"
    );
    let remote_pane = vm_html
        .split("<div id=\"remote\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<div id=\"settings\" hidden>").next())
        .expect("vm.html must contain top-level #remote pane before #settings");
    assert!(
        remote_pane.contains("id=\"host-cat-bridge-card\"")
            && remote_pane.contains("id=\"host-cat-bridge-title\">远程访问</h2>"),
        "vm.html #remote pane must house #host-cat-bridge-card"
    );
    let settings_pane = vm_html
        .split("<div id=\"settings\" hidden>")
        .nth(1)
        .and_then(|rest| rest.split("<section id=\"offline\"").next())
        .expect("vm.html must contain #settings pane");
    assert!(
        !settings_pane.contains("id=\"settings-tab-network\"")
            && !settings_pane.contains("id=\"settings-panel-network\"")
            && !settings_pane.contains("id=\"settings-egress-redirect\"")
            && !settings_pane.contains("id=\"host-egress-panel\"")
            && !settings_pane.contains("id=\"host-cat-bridge-card\""),
        "vm.html #settings must drop 网络与代理 tab, redirect banner, and keep egress/remote top-level"
    );
    assert!(
        settings_pane.contains(">CAT 账号</button>")
            && settings_pane.contains(">通用</button>")
            && settings_pane.contains(">软件更新</button>")
            && !settings_pane.contains("通用与运行")
            && !settings_pane.contains("网络与代理"),
        "vm.html #settings must expose exactly 3 crisp tabs: CAT 账号, 通用, 软件更新"
    );
    let settings_general = settings_pane
        .split("id=\"settings-panel-general\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"settings-panel-update\"").next())
        .expect("vm.html must contain #settings-panel-general");
    assert!(
        settings_general.contains("id=\"host-upstream-proxy-panel\"")
            && settings_general.contains("<details class=\"desktop-panel preference-group settings-advanced\" id=\"host-advanced-panel\">")
            && settings_general.contains(">编辑</button>"),
        "#settings-panel-general must house 默认上游代理, collapsed 高级设置, and crisp 编辑 trigger"
    );
    assert!(
        desktop_js.contains("if (message.action === 'egress')")
            || desktop_js.contains("if (message.action === \"egress\")"),
        "desktop.js must handle iframe postMessage action 'egress'"
    );
    assert!(
        desktop_js.contains("if (message.action === 'remote')")
            || desktop_js.contains("if (message.action === \"remote\")"),
        "desktop.js must handle iframe postMessage action 'remote'"
    );
    assert!(
        desktop_js.contains("invoke('host_terminal_proxy_status')")
            || desktop_js.contains("invoke(\"host_terminal_proxy_status\")"),
        "desktop.js must query existing local proxy status via host_terminal_proxy_status"
    );

    // 3. Standalone web mode (index.html): #egress-page exists, bottom .local-access card removed, replaced by top 接入客户端 + #local-client-connect-drawer
    assert!(
        index_html.contains("id=\"egress-page\"") && index_html.contains("data-tab-pane=\"egress\""),
        "index.html must include standalone egress tab pane"
    );
    let models_pane = index_html
        .split("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"egress-page\"").next())
        .expect("index.html must contain models pane");
    assert!(
        !models_pane.contains("id=\"local-access-title\"")
            && !models_pane.contains("class=\"local-access\"")
            && models_pane.contains("id=\"open-client-connect-btn\"")
            && models_pane.contains(">接入客户端</button>")
            && models_pane.contains(">添加来源</button>"),
        "模型来源 (#models) must replace permanent bottom local-access card with top 接入客户端 + 添加来源 actions"
    );
    let local_pane = index_html
        .split("<div class=\"launcher-stack\" id=\"agy-launcher\" data-tab-pane=\"local\"")
        .nth(1)
        .and_then(|rest| rest.split("id=\"terminal-workspace\"").next())
        .expect("index.html must contain local launcher pane");
    assert!(
        !local_pane.contains("local-access-title") && !local_pane.contains("class=\"local-access\""),
        "启动器 (#local) must not contain 客户端接入与模型调试"
    );
    assert!(
        workspace_js.contains("window.modelcatOpenTrial = (trigger = null) => {")
            && (workspace_js.contains("window.modelcatConnections?.openTrial(trigger);")
                || workspace_js.contains("window.modelcatConnections.openTrial(trigger);")),
        "window.modelcatOpenTrial must open #model-trial-drawer directly without #local-test"
    );
    assert!(
        workspace_js.contains("if (currentPage === \"models\") maskLocalKey();")
            || workspace_js.contains("if (currentPage === 'models') maskLocalKey();"),
        "leaving models tab must re-mask local gateway key"
    );

    // 4. Backend error/status copy references 左侧「固定出口」 instead of old Settings path
    assert!(
        embedded_terminal_rs.contains("左侧「固定出口」")
            && !embedded_terminal_rs.contains("设置 → AI"),
        "embedded_terminal.rs must reference 左侧「固定出口」"
    );
    assert!(
        control_rs.contains("左侧「固定出口」")
            && !control_rs.contains("设置 → AI"),
        "control.rs must reference 左侧「固定出口」"
    );

    // 5. Codex-audited regressions stay fixed & calm empty history state
    assert!(
        request_history_js.contains("history-empty-sub")
            && request_history_js.contains("调用模型后，请求记录会显示在这里。")
            && request_history_js.contains("添加来源")
            && request_history_js.contains("清除筛选")
            && !request_history_js.contains("调试模型")
            && !request_history_js.contains("window.modelcatNavigateTo?.('local')")
            && !request_history_js.contains("window.modelcatNavigateTo?.(\"local\")"),
        "request-history.js empty state must omit redundant 调试模型 CTA and show calm secondary hint while keeping 添加来源 and 清除筛选"
    );
    assert!(
        workspace_css.contains("#host-egress-offline")
            && workspace_css.contains("#host-egress-start-btn"),
        "workspace.css must style #host-egress-offline banner and #host-egress-start-btn"
    );
    assert!(
        workspace_js.contains("!document.hidden && !workspaceHidden"),
        "refreshActivity must pause polling while desktop guest iframe is hidden"
    );
    assert!(
        desktop_js.contains("hostCatRelayLoadSeq++;\n        hostCatRelayLoading = false;")
            || desktop_js.contains("hostCatRelayLoadSeq++;\n      hostCatRelayLoading = false;"),
        "desktop.js must clear hostCatRelayLoading when invalidating an in-flight load"
    );
}

#[test]
fn ui_polish_invariants_egress_launcher_and_fullbleed_terminal() {
    let vm_html = include_str!("../../web/vm.html");
    let desktop_js = include_str!("../../web/desktop.js");
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Minimalist single-card 固定出口 in vm.html & index.html
    assert!(vm_html.contains("id=\"host-egress-title\">固定出口</h2>"));
    assert!(vm_html.contains("多台设备共用同一 IP，减少因地址变化触发的验证。"));
    assert!(index_html.contains("id=\"cat-egress-title\">固定出口</h2>"));
    assert!(
        index_html.contains("多台设备共用同一 IP，减少因地址变化触发的验证。")
            || workspace_js.contains("多台设备共用同一 IP，减少因地址变化触发的验证。")
    );
    assert!(vm_html.contains("class=\"egress-kv-list\""));
    assert!(vm_html.contains("egress-action-btn"));
    assert!(!vm_html.contains("id=\"host-egress-proxy-note\""));
    assert!(index_html.contains("class=\"egress-kv-list\""));
    assert!(!index_html.contains("id=\"cat-egress-proxy-note\""));

    // 2. Full-width aligned 启动器 with 2-column model+terminal grid and unified fluid layout
    assert!(index_html.contains("class=\"launcher-model-terminal-grid\""));
    assert!(index_html.contains("class=\"launcher-cta-primary-group\""));
    assert!(workspace_css.contains("grid-template-columns: minmax(0, 1fr) clamp(260px, 34%, 400px);"));
    assert!(workspace_css.contains("grid-template-columns: repeat(3, minmax(0, 1fr));"));
    assert!(!workspace_css.contains("max-width: 760px;"));
    assert!(!workspace_css.contains("max-width: 1280px;"));
    let launcher_js = include_str!("../../web/launcher.js");
    let connections_js = include_str!("../../web/connections.js");
    let request_history_js = include_str!("../../web/request-history.js");
    assert!(launcher_js.contains("本机"));
    assert!(launcher_js.contains("云端自用"));
    assert!(launcher_js.contains("云端计费"));
    assert!(launcher_js.contains("\"自用\""));
    assert!(launcher_js.contains("\"按量\""));
    assert!(!launcher_js.contains("免费"));
    assert!(!connections_js.contains("免费"));
    assert!(!connections_js.contains("自有免费 self_free"));
    assert!(!connections_js.contains("CAT 付费 market_paid"));
    assert!(connections_js.contains("云端自用（不扣余额）"));
    assert!(connections_js.contains("云端计费（按量计费）"));
    assert!(!request_history_js.contains("免费"));
    assert!(request_history_js.contains("云端自用（不扣余额）"));
    assert!(request_history_js.contains("云端计费（按量计费）"));

    // 3. Full-bleed 终端 + single-layer clean tabs + hidden return-bar on top-level sidebar pages (including terminal)
    assert!(workspace_js.contains("document.body.dataset.activePage = tab;"));
    assert!(workspace_css.contains("body[data-active-page=\"terminal\"] > .workspace-main"));
    assert!(
        desktop_js.contains("SUBVIEW_RETURN_PAGES")
            && desktop_js.contains("new Set([\"settings\", \"network\"])")
            && desktop_js.contains("!canReturn || !origin && !fallbackToSettings"),
        "return-bar must be restricted to settings/network subviews (hidden on terminal & top-level pages)"
    );
    assert!(terminal_js.contains("term-tab-title"));
    assert!(
        !terminal_js.contains("term-tab-pill"),
        "terminal tabs must not cram model/proxy pills inside the tab button"
    );
}

#[test]
fn software_update_egress_autoprobing_and_launcher_memory_ui_invariants() {
    let vm_html = include_str!("../../web/vm.html");
    let desktop_js = include_str!("../../web/desktop.js");
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let launcher_js = include_str!("../../web/launcher.js");

    // 1. Software update card uses structured div#update-notes, native 立即更新 CTA, and zero innerHTML.
    assert!(vm_html.contains(r#"<div id="update-notes" class="update-notes-box"></div>"#));
    assert!(!vm_html.contains(r#"<pre id="update-notes""#));
    assert!(vm_html.contains("立即更新</button>"));
    assert!(!vm_html.contains("安装更新…"));
    assert!(!desktop_js.contains("安装更新…"));
    for required_id in [
        "update-available",
        "update-notes",
        "apply-update-btn",
        "apply-update-cancel",
        "apply-update-confirm-note",
        "check-update-btn",
        "update-version-pill",
        "update-latest-badge",
        "update-status",
        "update-reason",
    ] {
        assert!(
            vm_html.contains(&format!(r#"id="{required_id}""#)),
            "vm.html must preserve DOM id #{required_id}"
        );
    }
    let notes_fn = desktop_js
        .split("function renderReleaseNotes(")
        .nth(1)
        .and_then(|s| s.split("function resetHostUpdateConfirm(").next())
        .expect("desktop.js must define renderReleaseNotes");
    assert!(
        !notes_fn.contains("innerHTML"),
        "renderReleaseNotes must NEVER use innerHTML"
    );

    // 2. Egress card removes bulky header check button and moves icon-only refresh next to exit value + auto-probe.
    let vm_egress_head = vm_html
        .split(r#"id="host-egress-manage-link""#)
        .nth(1)
        .and_then(|s| s.split("</div>").next())
        .expect("vm.html must contain #host-egress-manage-link header actions");
    assert!(
        !vm_egress_head.contains("host-egress-seat-check-btn"),
        "vm.html egress header actions must only show 管理 ↗, not a bulky check button"
    );
    assert!(vm_html.contains("egress-check-icon-btn"));
    assert!(desktop_js.contains("EGRESS_AUTO_CHECK_TTL_MS"));
    assert!(desktop_js.contains("maybeAutoProbeHostEgress"));

    let idx_egress_head = index_html
        .split(r#"id="cat-egress-manage-link""#)
        .nth(1)
        .and_then(|s| s.split("</div>").next())
        .expect("index.html must contain #cat-egress-manage-link header actions");
    assert!(
        !idx_egress_head.contains("cat-egress-seat-check-btn"),
        "index.html egress header actions must only show 管理 ↗"
    );
    assert!(workspace_js.contains("maybeAutoProbeCatEgress"));

    // 3. Launcher persists per-tool model selection & hydrates from /api/launcher/terminals + /api/launcher/preferences.
    assert!(launcher_js.contains("/api/launcher/preferences"));
    assert!(launcher_js.contains("data?.last_models"));
    assert!(launcher_js.contains("rememberedModels"));

    // 4. App-boot background pre-warm + silent egress re-entry refresh preserves 60s check cache
    //    when target/config/region are unchanged, locks row heights (CLS = 0), removes middle dots
    //    on egress exit/traffic meta, and supports fresh-bypass 30s live traffic polling.
    assert!(desktop_js.contains("loadHostCatRelaySettings(true, { silent: hostCatRelayLoaded })"));
    assert!(desktop_js.contains("backgroundPrewarm: true"));
    assert!(desktop_js.contains("isHostEgressPrewarmFresh"));
    assert!(desktop_js.contains("probeHostCatRelayProfile("));
    assert!(desktop_js.contains("hostEgressCheckFingerprint"));
    assert!(
        desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 30_000;")
            || desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 3e4;")
            || desktop_js.contains("HOST_EGRESS_POLL_INTERVAL_MS = 30000;")
    );
    assert!(desktop_js.contains("renderHostEgressTraffic"));
    assert!(desktop_js.contains("renderEgressMetaItems"));
    assert!(vm_html.contains("host-egress-traffic-row"));
    assert!(vm_html.contains("egress-kv-row--traffic"));
    assert!(workspace_js.contains("function probeCatRelayProfile("));
    assert!(workspace_js.contains("isCatEgressPrewarmFresh"));
    assert!(workspace_js.contains("backgroundPrewarm: true"));
    assert!(workspace_js.contains("catEgressCheckFingerprint"));
    assert!(
        workspace_js.contains("CAT_EGRESS_POLL_INTERVAL_MS = 30_000")
            || workspace_js.contains("CAT_EGRESS_POLL_INTERVAL_MS = 3e4")
            || workspace_js.contains("CAT_EGRESS_POLL_INTERVAL_MS = 30000")
    );
    assert!(workspace_js.contains("renderCatEgressTraffic"));
    assert!(workspace_js.contains("renderCatEgressMetaItems"));
    assert!(index_html.contains("cat-egress-traffic-row"));
    assert!(index_html.contains("egress-kv-row--traffic"));

    // 5. Narrow connection cards reset flex-basis on column flip, span full-width toolbar border-top,
    //    and avoid stranded leading middle-dot separators when metadata wraps.
    let workspace_css = include_str!("../../web/workspace.css");
    let narrow_card_block = workspace_css
        .split("@container (max-width: 520px)")
        .nth(1)
        .and_then(|s| s.split("/* Expanded CAT model list").next())
        .expect("workspace.css must contain @container (max-width: 520px) connection card rules");
    assert!(narrow_card_block.contains(".connection-row .connection-main"));
    assert!(narrow_card_block.contains("flex: 0 0 auto;"));
    assert!(narrow_card_block.contains("width: 100%;"));
    assert!(narrow_card_block.contains("margin-inline-start: 0;"));

    // 6. Embedded terminal auto-scrolls the active tab into view when activating/creating tabs.
    let terminal_js = include_str!("../../web/terminal.js");
    assert!(terminal_js.contains("scrollActiveTabIntoView"));
    assert!(
        terminal_js.contains("scrollIntoView?.({ inline: 'nearest', block: 'nearest' })")
            || terminal_js.contains("scrollIntoView?.({ inline: \"nearest\", block: \"nearest\" })")
    );
}

#[test]
fn return_bar_subview_isolation_and_guest_iframe_focus_invariants() {
    let desktop_js = include_str!("../../web/desktop.js");
    let connections_js = include_str!("../../web/connections.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // Bug 1: #return-bar must only appear on settings/network subviews, never top-level pages like models
    assert!(desktop_js.contains("SUBVIEW_RETURN_PAGES"));
    assert!(desktop_js.contains("new Set([\"settings\", \"network\"])"));
    assert!(desktop_js.contains("const canReturn = SUBVIEW_RETURN_PAGES.has(page);"));
    assert!(desktop_js.contains("if (returnBar) returnBar.hidden = !canReturn || !origin && !fallbackToSettings;"));
    assert!(desktop_js.contains("if (!SUBVIEW_RETURN_PAGES.has(page)) {\n      returnPath.length = 0;\n    }"));

    // host-remote-open-models must navigate to top-level models without pushing onto returnPath
    let open_models_idx = desktop_js
        .find("byId(\"host-remote-open-models\")?.addEventListener(\"click\"")
        .expect("host-remote-open-models click listener must exist");
    let open_models_slice = &desktop_js[open_models_idx..(open_models_idx + 120).min(desktop_js.len())];
    assert!(
        open_models_slice.contains("openPage(\"models\", true)"),
        "host-remote-open-models must open models page: {open_models_slice}"
    );
    assert!(
        !open_models_slice.contains("rememberOrigin"),
        "host-remote-open-models must not push onto returnPath: {open_models_slice}"
    );

    // Bug 2: switching from host page to guest iframe must focus guest iframe, never hidden host #page-title
    assert!(desktop_js.contains("function focusGuestFrame("));
    assert!(desktop_js.contains("guest.inert = false;"));
    assert!(desktop_js.contains("guest.focus({ preventScroll: true });"));
    assert!(desktop_js.contains("guest.contentWindow?.focus?.();"));
    assert!(
        desktop_js.contains("else if (!usesGuest(page)) {"),
        "openPage must guard host #page-title/#key focus behind !usesGuest(page)"
    );

    // .desktop-stage > iframe must not carry user-select: none or isolation: isolate (triggers macOS WKWebView grey-wash compositing bug)
    assert!(
        !workspace_css.contains(".desktop-stage > iframe { isolation: isolate; }"),
        ".desktop-stage > iframe must not set isolation: isolate"
    );
    assert!(
        workspace_css.contains(
            "html:has(> .workspace.embedded), .workspace.embedded, .embedded > .workspace-main, #workspace-frame { background-color: var(--canvas); }"
        ),
        "embedded html/workspace/iframe must share opaque --canvas background"
    );
    assert!(
        !workspace_css.contains(".desktop-stage > iframe { -webkit-user-select:none"),
        ".desktop-stage > iframe must not set user-select: none"
    );
    assert!(workspace_css.contains("input:not([type=\"checkbox\"], [type=\"radio\"]), textarea {"));
    assert!(workspace_css.contains("-webkit-user-select: text;"));
    assert!(workspace_css.contains("user-select: text;"));

    // Synchronous dialog cleanup on tab switch and aligned native window canvas color
    let dismiss_idx = connections_js
        .find("dismissEditor() {")
        .expect("connections.js must define dismissEditor()");
    let dismiss_slice = &connections_js[dismiss_idx..(dismiss_idx + 600).min(connections_js.len())];
    assert!(
        dismiss_slice.contains("connectionPanel.dismiss()")
            && dismiss_slice.contains("trialPanel.dismiss()")
            && dismiss_slice.contains("clientConnectPanel.dismiss()")
            && dismiss_slice.contains("remove-connection")
            && !dismiss_slice.contains("connectionPanel.close(")
            && !dismiss_slice.contains("trialPanel.close(")
            && !dismiss_slice.contains("clientConnectPanel.close("),
        "dismissEditor() must synchronously dismiss drawers and confirm dialogs: {dismiss_slice}"
    );
    let terminal_js = include_str!("../../web/terminal.js");
    assert!(
        terminal_js.contains("activeTab?.term?.blur?.()"),
        "terminal.js onHide() must blur active xterm terminal"
    );
    let desktop_rs = include_str!("../desktop.rs");
    assert!(
        desktop_rs.contains("Color(250, 248, 245, 255)")
            && desktop_rs.contains("Color(25, 26, 27, 255)"),
        "desktop.rs canvas_color must match CSS --canvas light (#faf8f5) and dark (#191a1b)"
    );

    // Drawer inputs must use focusDrawerField with RAF settlement and reclaim frame focus on pointerdown
    assert!(connections_js.contains("function focusDrawerField("));
    assert!(connections_js.contains("if (!document.hasFocus()) window.focus();"));
    assert!(connections_js.contains("focusDrawerField(keyInput);"));
}

#[test]
fn connections_empty_state_no_duplicate_primary_cta_and_bounded_desktop_quit() {
    let connections_js = include_str!("../../web/connections.js");
    let desktop_rs = include_str!("../desktop.rs");
    let local_host_rs = include_str!("../local_host.rs");

    let empty_idx = connections_js
        .find("card.id = \"connections-empty\";")
        .expect("connections.js must render #connections-empty");
    let empty_end = connections_js[empty_idx..]
        .find("list.replaceChildren(card);")
        .expect("connections.js must mount #connections-empty card");
    let empty_block = &connections_js[empty_idx..empty_idx + empty_end];

    assert!(
        !empty_block.contains(".className = \"primary\"")
            && !empty_block.contains(".className = 'primary'"),
        "#connections-empty must never render competing .primary buttons: {empty_block}"
    );
    assert!(
        empty_block.contains("if (source === \"all\")")
            && empty_block.contains("card.append(title, desc, actions);")
            && empty_block.contains("} else {\n          card.append(title, desc);\n        }"),
        "single-category empty tabs must render only title + desc without duplicate CTA buttons: {empty_block}"
    );
    assert!(
        !empty_block.contains("source === \"api_key\" ?")
            || !empty_block.contains("else if (source === \"api_key\")"),
        "single-category empty tabs must not append duplicate action buttons"
    );

    // handle_desktop_quit must bound shutdown_local_host() with a 3-second timeout before app.exit(0)
    assert!(desktop_rs.contains("const DESKTOP_QUIT_SHUTDOWN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);"));
    let quit_idx = desktop_rs
        .find("fn handle_desktop_quit(")
        .expect("desktop.rs must define handle_desktop_quit");
    let quit_end = desktop_rs[quit_idx..]
        .find("fn handle_system_exit(")
        .expect("desktop.rs must define handle_system_exit after handle_desktop_quit");
    let quit_block = &desktop_rs[quit_idx..quit_idx + quit_end];
    assert!(
        quit_block.contains("tokio::time::timeout(\n            DESKTOP_QUIT_SHUTDOWN_TIMEOUT,\n            local_host.shutdown_local_host(),\n        )")
            && quit_block.contains("app.exit(0);"),
        "handle_desktop_quit must bound shutdown_local_host with a 3s timeout before app.exit(0): {quit_block}"
    );

    // shutdown_local_host_blocking must also bound shutdown to 3s so Dock -> Quit never hangs
    let blocking_idx = local_host_rs
        .find("pub fn shutdown_local_host_blocking(")
        .expect("local_host.rs must define shutdown_local_host_blocking");
    let blocking_slice = &local_host_rs[blocking_idx..(blocking_idx + 1200).min(local_host_rs.len())];
    assert!(
        blocking_slice.contains("Duration::from_secs(3)")
            && blocking_slice.contains("tokio::time::timeout(")
            && blocking_slice.contains("recv_timeout(BLOCKING_SHUTDOWN_TIMEOUT)"),
        "shutdown_local_host_blocking must bound both async shutdown and thread wait to 3s"
    );

    // Option C fixed-egress consolidation: launcher & quick-launch omit per-launch 走固定出口 switch;
    // global terminal default switch lives on 固定出口 page and terminal badge exposes single-session popover.
    let index_html = include_str!("../../web/index.html");
    let vm_html = include_str!("../../web/vm.html");
    let workspace_css = include_str!("../../web/workspace.css");
    assert!(
        !index_html.contains("id=\"launcher-embedded-proxy-box\"")
            && !index_html.contains("id=\"launcher-embedded-proxy\"")
            && !index_html.contains("id=\"term-ql-proxy-box\"")
            && !index_html.contains("id=\"term-ql-proxy\""),
        "launcher & quick-launch must omit per-launch 走固定出口 toggle after Option C consolidation"
    );
    assert!(
        vm_html.contains("id=\"host-egress-scope-panel\"")
            && vm_html.contains("id=\"host-egress-terminal-default\"")
            && index_html.contains("id=\"cat-egress-scope-panel\"")
            && index_html.contains("id=\"cat-egress-terminal-default\"")
            && index_html.contains("id=\"term-proxy-popover\""),
        "固定出口 page must host 使用范围 card + global terminal default switch, and terminal must include #term-proxy-popover"
    );
    let proxy_css_idx = workspace_css
        .find(".launcher-proxy-inline {")
        .expect("workspace.css must define .launcher-proxy-inline");
    let proxy_css_slice = &workspace_css[proxy_css_idx..(proxy_css_idx + 3200).min(workspace_css.len())];
    assert!(
        proxy_css_slice.contains("border: 0;")
            && proxy_css_slice.contains("background: transparent;")
            && proxy_css_slice.contains("padding: 0;")
            && workspace_css.contains(".egress-scope-card")
            && workspace_css.contains(".term-proxy-popover"),
        "workspace.css must keep borderless inline toggle styling and style .egress-scope-card and .term-proxy-popover"
    );
    let terminal_js = include_str!("../../web/terminal.js");
    assert!(
        terminal_js.contains("Gatekeeper")
            && terminal_js.contains("系统设置 → 隐私与安全性")
            && terminal_js.contains("exitCode !== 137"),
        "terminal.js must emit actionable macOS Gatekeeper guidance when a managed tool exits with SIGKILL"
    );
}

#[test]
fn idle_energy_visibility_animations_and_adaptive_polling_guards() {
    let desktop_rs = include_str!("../desktop.rs");
    let traffic_rs = include_str!("../traffic.rs");
    let gateway_rs = include_str!("../gateway.rs");
    let desktop_js = include_str!("../../web/desktop.js");
    let connections_js = include_str!("../../web/connections.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_js = include_str!("../../web/workspace.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Native desktop window emits desktop-window-visibility on focus, minimize/resize, hide, quit, and show
    assert!(
        desktop_rs.contains("desktop-window-visibility")
            && desktop_rs.contains("WindowEvent::Focused(focused)")
            && desktop_rs.contains("emit_main_window_visibility(window.app_handle(), visible, *focused);")
            && desktop_rs.contains("hide_or_close_main_window(window.app_handle());")
            && desktop_rs.contains("emit_main_window_visibility(&app_handle, false, false);")
            && desktop_rs.contains("emit_main_window_visibility(&app_handle, true, true);"),
        "desktop.rs must emit desktop-window-visibility with distinct visible/focused state on focus/blur, hide, quit, and show"
    );

    // 2. Host shell listens for desktop-window-visibility and propagates visibility to guest
    assert!(
        desktop_js.contains("desktop-window-visibility")
            && desktop_js.contains("type: \"visibility\"")
            && desktop_js.contains("isHostVisible()"),
        "desktop.js must listen for desktop-window-visibility, guard polls with isHostVisible(), and forward visibility to guest"
    );

    // 3. Guest workspace.js handles visibility message and eliminates raw aggressive setInterval polling
    assert!(
        (workspace_js.contains("message?.type === \"visibility\"")
            || workspace_js.contains("message?.type === 'visibility'"))
            && workspace_js.contains("syncWorkspaceHiddenState"),
        "workspace.js must handle parent visibility messages and sync topology/timers immediately"
    );
    assert!(
        !workspace_js.contains("setInterval(refreshActivity, 500)")
            && !workspace_js.contains("setInterval(refreshTraffic, 2000)")
            && !workspace_js.contains("setInterval(() => { if (token && config) refresh().catch(() => {}); }, 10000)"),
        "workspace.js must not use raw unconditional 500ms/2000ms/10000ms setInterval polling"
    );
    assert!(
        (workspace_js.contains("return busy ? 750 : 4000;")
            || workspace_js.contains("return busy ? 750 : 4e3;"))
            && (workspace_js.contains("return (activeRequests ?? 0) > 0 ? 2000 : 5000;")
                || workspace_js.contains("return (activeRequests ?? 0) > 0 ? 2e3 : 5e3;"))
            && workspace_js.contains("!document.hidden && !workspaceHidden && token && config"),
        "workspace.js must back off activity/traffic/status polling when idle and pause when hidden"
    );

    // 4. CSS gates heavy stroke-dashoffset SVG repaints away from idle, keeps GPU-composited breath/orbit when visible, and stops all animations when hidden
    assert!(
        !workspace_css.contains("[data-topology=\"workspace\"][data-visible=\"true\"][data-activity=\"idle\"] [data-wire][data-state=\"online\"] .route-trail")
            && workspace_css.contains("[data-topology=\"workspace\"][data-visible=\"true\"][data-workspace=\"online\"]:is([data-activity=\"warm\"], [data-activity=\"active\"])")
            && !workspace_css.contains("tunnel-dash-flow")
            && !workspace_css.contains("tunnel-sheath"),
        "workspace.css must gate circuit-flow stroke-dashoffset repaints to active/warm/pending states only and omit legacy tunnel-sheath/tunnel-dash-flow pipes"
    );
    assert!(
        workspace_css.contains("will-change: transform, opacity;")
            && workspace_css.contains(":root[data-window-hidden=\"true\"] *")
            && workspace_css.contains("animation: none !important;"),
        "workspace.css must GPU-hint active core glow and pause all animations when window is hidden/unfocused"
    );

    // 5. Connections & terminal timers are gated by visibility and active state
    assert!(
        connections_js.contains("syncCooldownTimer")
            && connections_js.contains("isConnectionsHostVisible"),
        "connections.js must run cooldown ticks on-demand and pause when hidden"
    );
    assert!(
        terminal_js.contains("shouldPollBackgroundSessions")
            && terminal_js.contains("isWindowVisible"),
        "terminal.js must gate background session polling by active sessions and window visibility"
    );

    // 6. Rust backend avoids 2s idle SQLite write churn and 1Hz unbound gateway wakeups
    assert!(
        traffic_rs.contains("IDLE_SAMPLE_INTERVAL")
            && traffic_rs.contains("IDLE_HEARTBEAT_SECS"),
        "traffic.rs must back off idle SQLite persistence to heartbeat interval"
    );
    assert!(
        gateway_rs.contains("Duration::from_secs(30)"),
        "gateway.rs must use longer idle wait when unbound"
    );
}

#[test]
fn overview_topology_is_simplified_and_free_of_middle_dots() {
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let visuals_js = include_str!("../../web/visuals.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Symmetric 2 -> 1 -> 2 true data-flow topology (Left Ingress -> ModelCat Hub -> Right Egress) with matching inline wire badges
    assert!(
        (visuals_js.contains("agent: \"M134 48C199.5 48 199.5 84 265 84\"")
            || visuals_js.contains("agent: 'M134 48C199.5 48 199.5 84 265 84'"))
            && (visuals_js.contains("gateway: \"M134 148C199.5 148 199.5 112 265 112\"")
                || visuals_js.contains("gateway: 'M134 148C199.5 148 199.5 112 265 112'"))
            && (visuals_js.contains("cloud: \"M335 84C400.5 84 400.5 48 466 48\"")
                || visuals_js.contains("cloud: 'M335 84C400.5 84 400.5 48 466 48'"))
            && (visuals_js.contains("localModel: \"M335 112C400.5 112 400.5 148 466 148\"")
                || visuals_js.contains("localModel: 'M335 112C400.5 112 400.5 148 466 148'"))
            && visuals_js.contains("mc-wire-online-in")
            && visuals_js.contains("mc-wire-online-out")
            && visuals_js.contains("route-port")
            && !visuals_js.contains("topology-dock-plate")
            && !visuals_js.contains("mc-wire-shadow-blur"),
        "visuals.js must render symmetric 2->1->2 left-to-right S-curves, directional wire gradients, and anchor ports without skeuomorphic dock plates or wire shadows"
    );
    assert!(
        visuals_js.contains("topology-pill")
            && visuals_js.contains("topology-wire-badge")
            && visuals_js.contains("topology-wire-badge-icon")
            && visuals_js.contains("topology-wire-badge-label")
            && visuals_js.contains("remoteBadge: gateway")
            && visuals_js.contains("云端模型")
            && visuals_js.contains("本地模型")
            && visuals_js.contains("我的其他设备")
            && !visuals_js.contains("topology-stage-grid")
            && !visuals_js.contains("topology-stage-halo")
            && !visuals_js.contains("topology-badge-dot")
            && !visuals_js.contains("topology-egress-badge")
            && !visuals_js.contains("tunnel-sheath")
            && !visuals_js.contains("tunnel-chevron")
            && !visuals_js.contains("topology-tunnel-overlays"),
        "visuals.js must render uniform 2->1->2 endpoint pills and matching inline wire badges with synced gateway state and no legacy coin/dock/tunnel chrome"
    );
    assert!(
        workspace_css.contains(".topology-wire-badge")
            && workspace_css.contains(".topology-pill")
            && workspace_css.contains("width: 116px;")
            && !workspace_css.contains(".topology-badge-dot")
            && !workspace_css.contains(".topology-stage-grid")
            && !workspace_css.contains(".topology-dock-plate")
            && !workspace_css.contains(".route-shadow")
            && !workspace_css.contains("--hero-canvas-bg")
            && !workspace_css.contains("--hero-grid-dot")
            && !workspace_css.contains("--stage-tray-bg")
            && !workspace_css.contains("--core-lip")
            && !workspace_css.contains("--pill-lip")
            && !workspace_css.contains(".tunnel-sheath")
            && !workspace_css.contains(".tunnel-flow"),
        "workspace.css must style the clean macOS 2->1->2 topology with consistent inline wire badges and uniform pills without heavy skeuomorphic dock/lip/grid chrome"
    );
    assert!(
        (workspace_js.contains("node.dataset.node === \"gateway\" || node.dataset.node === \"remoteBadge\"")
            || workspace_js.contains("node.dataset.node === 'gateway' || node.dataset.node === 'remoteBadge'"))
            && (workspace_js.contains("node.dataset.node === \"egress\"")
                || workspace_js.contains("node.dataset.node === 'egress'"))
            && workspace_js.contains("openEgressPage();"),
        "workspace.js must route clicks on gateway pill, remoteBadge, and egress wire badge to remote access and fixed egress pages"
    );

    // 1b. Connections edit drawer & diagnostics UX polish
    let connections_js = include_str!("../../web/connections.js");
    assert!(
        connections_js.contains("matchOfficialApiPreset")
            && connections_js.contains("已锁定官方端点，可在本机调用或映射到 CAT。")
            && connections_js.contains("strictLockRow.hidden = !dedicated")
            && !connections_js.contains("connection-remote-id-row")
            && !workspace_css.contains("connection-remote-id-row")
            && connections_js.contains("官方端点")
            && connections_js.contains("已映射到你的 CAT 账号，可在「远程访问」页查看跨设备调用方式；点击取消映射")
            && connections_js.contains("formatCooldownRemaining")
            && connections_js.contains("请求受限")
            && !connections_js.contains("'编辑 · '")
            && !connections_js.contains("\"编辑 · \""),
        "connections.js must lock official endpoints on edit, hide strict-lock row for cat_relay, omit redundant remote ID row on source cards, declutter official endpoint hosts, and format cooldowns cleanly"
    );
    assert!(
        index_html.contains("<strong>禁止自动直连</strong>")
            && !index_html.contains("<strong>严格出口锁</strong>"),
        "index.html must use plain Chinese label 禁止自动直连 instead of jargon 严格出口锁"
    );

    // 2. Overview HTML & personal hub renderer must not contain decorative middle dots
    let overview_start = index_html
        .find("<div class=\"overview\" data-tab-pane=\"overview\">")
        .expect("overview pane must exist");
    let overview_end = index_html
        .find("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .expect("models pane must follow overview");
    let overview_html = &index_html[overview_start..overview_end];
    assert!(
        !overview_html.contains('·'),
        "overview static HTML must not contain decorative · middle dots"
    );
    assert!(
        overview_html.contains("模型调用")
            && !overview_html.contains("上游模型 · 调用")
            && !overview_html.contains("跨端远程调用 · 不扣余额"),
        "overview HTML must use clean spacing/punctuation instead of middle dots"
    );

    let strip_start = workspace_js
        .find("function renderOverviewStatusStrip(s, nodeRunning)")
        .expect("renderOverviewStatusStrip must exist in workspace.js");
    let strip_end = workspace_js
        .find("function renderWorkspaceRuntime()")
        .expect("renderWorkspaceRuntime must follow renderOverviewStatusStrip in workspace.js");
    let strip_js = &workspace_js[strip_start..strip_end];
    assert!(
        !strip_js.contains('·'),
        "renderOverviewStatusStrip must not emit decorative · middle dots"
    );
    assert!(
        !index_html.contains("'远程访问 · '")
            && !workspace_js.contains("'远程访问 · '")
            && !workspace_js.contains("\"远程访问 · \""),
        "overview header badge must not contain decorative · middle dots"
    );
}

#[test]
fn overview_plan_a_consolidates_into_two_cards_with_four_column_strip() {
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let workspace_css = include_str!("../../web/workspace.css");

    let overview_start = index_html
        .find("<div class=\"overview\" data-tab-pane=\"overview\">")
        .expect("overview pane must exist");
    let overview_end = index_html
        .find("<section class=\"connections-panel\" data-tab-pane=\"models\"")
        .expect("models pane must follow overview");
    let overview_html = &index_html[overview_start..overview_end];

    // 1. Primary CTA is 打开启动器, secondary quiet CTA is 调试模型
    assert!(
        overview_html.contains("id=\"workspace-launcher\" class=\"primary\" data-icon=\"play\">打开启动器</button>")
            && overview_html.contains("id=\"workspace-next\" class=\"quiet-button\""),
        "overview hero must make 打开启动器 the sole primary CTA and 调试模型 a quiet secondary button"
    );

    // 2. Old 3-col runtime-strip and 2x2 personal-hub-grid + duplicate CAT balance card are removed
    assert!(
        !overview_html.contains("personal-hub-grid")
            && !overview_html.contains("CAT 账户余额")
            && !overview_html.contains("runtime-strip")
            && !workspace_css.contains(".personal-hub-grid"),
        "overview must remove legacy personal-hub-grid, duplicate CAT balance card, and runtime-strip"
    );

    // 3. Unified 4-col clickable status strip anchored inside Card 1
    assert!(
        overview_html.contains("id=\"overview-status-strip\"")
            && overview_html.contains("id=\"strip-card-connections\"")
            && overview_html.contains("id=\"strip-card-egress\"")
            && overview_html.contains("id=\"strip-card-remote\"")
            && overview_html.contains("id=\"strip-card-requests\"")
            && workspace_css.contains(".overview-status-strip")
            && workspace_css.contains("grid-template-columns: repeat(4, minmax(0, 1fr));"),
        "overview Card 1 must include the unified single-row 4-column clickable status strip"
    );

    // 4. Col 1 shows N 个来源 / 已启用 M 个 (never model count); Col 4 shows integer 0 when idle and — only when null
    let strip_start = workspace_js
        .find("function renderOverviewStatusStrip(s, nodeRunning)")
        .expect("renderOverviewStatusStrip must exist in workspace.js");
    let strip_end = workspace_js
        .find("function renderWorkspaceRuntime()")
        .expect("renderWorkspaceRuntime must follow renderOverviewStatusStrip in workspace.js");
    let strip_js = &workspace_js[strip_start..strip_end];
    assert!(
        strip_js.contains("`${conns.length} 个来源`")
            && strip_js.contains("`已启用 ${enabledConns.length} 个`")
            && !strip_js.contains("${modelCount} 模型")
            && strip_js.contains("activeRequests === null")
            && strip_js.contains("String(activeNum)"),
        "renderOverviewStatusStrip must render source count (N 个来源 / 已启用 M 个) without model count and numeric 0 for idle requests"
    );
}

#[test]
fn trial_drawer_embeds_searchable_model_picker_and_removes_middle_dots() {
    let index_html = include_str!("../../web/index.html");
    let connections_js = include_str!("../../web/connections.js");
    let workspace_css = include_str!("../../web/workspace.css");

    let drawer_start = index_html
        .find("<dialog id=\"model-trial-drawer\"")
        .expect("#model-trial-drawer must exist");
    let drawer_end = index_html[drawer_start..]
        .find("</dialog>")
        .map(|offset| drawer_start + offset + "</dialog>".len())
        .expect("#model-trial-drawer closing tag must exist");
    let drawer_html = &index_html[drawer_start..drawer_end];

    // 1. Searchable model picker & popover live INSIDE #model-trial-drawer (top-layer safe)
    assert!(
        drawer_html.contains("class=\"trial-model-bar\"")
            && drawer_html.contains("id=\"trial-model-picker-trigger\"")
            && drawer_html.contains("id=\"trial-model-picker-panel\"")
            && drawer_html.contains("id=\"trial-model-picker-search\"")
            && drawer_html.contains("id=\"trial-model-picker-results\"")
            && drawer_html.contains("<button type=\"button\" id=\"trial-destination-trigger\""),
        "#model-trial-drawer must embed the searchable model selector trigger, top-layer-safe popover, and clickable destination trigger"
    );

    // 2. Zero decorative · middle dots anywhere in #model-trial-drawer (including composer shortcuts)
    assert!(
        !drawer_html.contains('·'),
        "#model-trial-drawer must not contain decorative · middle dots"
    );
    assert!(
        drawer_html.contains("<span>Enter 发送</span><span>Shift+Enter 换行</span>"),
        "#model-trial-drawer composer footer must render spaced spans instead of a middle dot"
    );

    // 3. Compiled connections.js wires in-drawer picker selection, filtering, and Escape/cancel isolation
    assert!(
        connections_js.contains("trial-model-picker-trigger")
            && connections_js.contains("trial-model-picker-panel")
            && connections_js.contains("trial-destination-trigger")
            && connections_js.contains("selectTrialModel")
            && connections_js.contains("refreshTrialPicker")
            && connections_js.contains("closeTrialPicker")
            && connections_js.contains("stopImmediatePropagation"),
        "connections.js must wire in-drawer model picker selection, search, and Escape/cancel guard"
    );

    // 4. workspace.css styles the in-drawer model bar, popover, and clickable destination station
    assert!(
        workspace_css.contains("#model-trial-drawer .trial-model-bar")
            && workspace_css.contains("#model-trial-drawer #trial-model-picker-panel")
            && workspace_css.contains("button.model-destination")
            && !workspace_css.contains(".destination-caret"),
        "workspace.css must style the in-drawer model selector bar, popover, and clickable destination trigger without a duplicate route chevron"
    );

    // 4b. #trial-details-popover clamps inside #model-trial-drawer/viewport and #trial-destination-trigger omits duplicate chevron
    assert!(
        !drawer_html.contains("destination-caret")
            && drawer_html.contains("<b id=\"destination-model\">选择模型</b>"),
        "#trial-destination-trigger must omit duplicate chevron while keeping #destination-model"
    );
    assert!(
        connections_js.contains("positionTrialDetailsPopover")
            && connections_js.contains("isTrialDetailsPopoverOpen")
            && connections_js.contains("beforetoggle")
            && connections_js.contains("trialDetailsSuppressNextCancel")
            && connections_js.contains("cleanDestinationModel"),
        "connections.js must dynamically clamp #trial-details-popover inside the drawer/viewport and render clean destination model IDs"
    );
    assert!(
        workspace_css.contains("width: min(24rem, calc(100vw - 32px))")
            && workspace_css.contains("max-height: min(26rem, calc(100vh - 32px))"),
        "workspace.css must clamp #trial-details-popover width and height within the viewport"
    );

    // 4c. Launcher sorts models by SSOT release_date newest-first and terminal tabs omit · middle dot
    let launcher_js = include_str!("../../web/launcher.js");
    let terminal_js = include_str!("../../web/terminal.js");
    assert!(
        launcher_js.contains("compareByReleaseDateThenName")
            && launcher_js.contains("release_date"),
        "launcher.js must sort models newest release_date first ahead of undated slugs"
    );
    assert!(
        terminal_js.contains("term-tab-tool")
            && terminal_js.contains("term-tab-dir")
            && !terminal_js.contains("} · ${dirName}"),
        "terminal.js must render terminal tab titles with separate spans and zero · middle dot"
    );

    // 5. Overview topology center hub removes redundant ModelCat caption text and uses clean macOS squircle elevation
    let visuals_js = include_str!("../../web/visuals.js");
    assert!(
        visuals_js.contains(
            "<span class=\"topology-core-caption\" aria-hidden=\"true\">停止工作区</span>"
        ) && !visuals_js.contains("<span>ModelCat</span>"),
        "overview topology-core must omit redundant ModelCat text at rest and keep hover stop caption"
    );
    assert!(
        workspace_css
            .contains(".topology-panel .topology[data-topology=\"workspace\"] .topology-core")
            && workspace_css.contains("border-radius: 16px;")
            && workspace_css.contains("border: 1px solid var(--core-edge);")
            && !workspace_css.contains("border-bottom: 3px solid var(--core-lip)"),
        "workspace.css must apply clean 16px squircle elevation without thick 3px skeuomorphic rim to the workspace center topology-core"
    );

    // 6. Connections diagnostics card avoids internal jargon/middle dots and uses consistent 映射到 CAT / 远程访问 terminology
    assert!(
        !connections_js.contains("未命中冷却")
            && !connections_js.contains("· 严格锁")
            && !connections_js.contains("检测异常 · ")
            && !connections_js.contains("私有桥接")
            && !connections_js.contains("远程已开")
            && !connections_js.contains("开放远程")
            && !connections_js.contains("远程受限")
            && connections_js.contains("映射到 CAT")
            && connections_js.contains("已映射")
            && connections_js.contains("不可映射")
            && !connections_js.contains("远程调用 ID"),
        "connections.js must omit 严格锁/未命中冷却/middle dots/私有桥接/远程已开/开放远程 and redundant 远程调用 ID card row, using 映射到 CAT/已映射/不可映射 terminology"
    );
}

#[test]
fn model_sources_ia_and_local_client_connect_drawer_contract() {
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let vm_html = include_str!("../../web/vm.html");
    let navigation_js = include_str!("../../web/navigation.js");
    let desktop_js = include_str!("../../web/desktop.js");
    let launcher_js = include_str!("../../web/launcher.js");
    let connections_js = include_str!("../../web/connections.js");
    let visuals_js = include_str!("../../web/visuals.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Sidebar & cross-page naming: 工作台 / 模型来源 / 账号设置; zero 上游连接 across shipped WebUI assets
    assert!(
        navigation_js.contains("工作台")
            && navigation_js.contains("模型来源")
            && navigation_js.contains("账号设置")
            && !navigation_js.contains("模型与工具")
            && !navigation_js.contains("账号与设置"),
        "navigation.js must use 工作台, 模型来源, and 账号设置"
    );
    for (asset_name, content) in [
        ("vm.html", vm_html),
        ("index.html", index_html),
        ("workspace.js", workspace_js),
        ("navigation.js", navigation_js),
        ("desktop.js", desktop_js),
        ("launcher.js", launcher_js),
        ("connections.js", connections_js),
        ("visuals.js", visuals_js),
    ] {
        assert!(
            !content.contains("上游连接"),
            "{asset_name} must not contain retired label 上游连接"
        );
        for retired_remote in [
            "开放远程",
            "远程已开",
            "远程受限",
            "私有桥接",
            "通道已开启",
            "本机算力",
            "本人跨端",
            "一键开启",
            "已在线",
            "本机模型跨端调用",
        ] {
            assert!(
                !content.contains(retired_remote),
                "{asset_name} must not contain retired remote access label {retired_remote:?}"
            );
        }
    }
    assert!(
        visuals_js.contains("我的其他设备")
            && visuals_js.contains("远程访问")
            && visuals_js.contains("↓ 远程接收")
            && visuals_js.contains("↑ 远程发送"),
        "visuals.js must use 我的其他设备, 远程访问, and ↓ 远程接收 / ↑ 远程发送"
    );
    assert!(
        desktop_js.contains("解绑将关闭远程访问")
            && desktop_js.contains("已连接")
            && workspace_js.contains("已映射 ${bridgeConnCount} 个来源")
            && workspace_js.contains("尚未映射来源"),
        "desktop.js and workspace.js must use 解绑, 已连接, 已映射 N 个来源, and 尚未映射来源"
    );
    assert!(
        index_html.contains("aria-label=\"模型来源\"")
            && !index_html.contains("aria-label=\"连接配置\"")
            && workspace_js.contains("`${conns.length} 个来源`")
            && workspace_js.contains("`已启用 ${enabledConns.length} 个`")
            && workspace_js.contains("已全部停用")
            && workspace_js.contains("尚未添加"),
        "index.html and workspace.js must use 模型来源 aria-label and consistent Overview KPI metric formula"
    );

    // 2. Plan A: permanent bottom card removed; top 接入客户端 + #local-client-connect-drawer added; API Key tab preserved
    assert!(
        !index_html.contains("id=\"local-access-title\"")
            && !index_html.contains("id=\"local-model\"")
            && !index_html.contains("id=\"local-test\"")
            && !index_html.contains("id=\"local-api\"")
            && index_html.contains("<span>API Key <em class=\"filter-count\"")
            && index_html.contains("id=\"open-client-connect-btn\"")
            && index_html.contains(">接入客户端</button>"),
        "Plan A must remove permanent bottom card/select and expose top 接入客户端 button while keeping API Key filter tab"
    );

    let drawer_start = index_html
        .find("<dialog id=\"local-client-connect-drawer\"")
        .expect("#local-client-connect-drawer must exist");
    let drawer_end = index_html[drawer_start..]
        .find("</dialog>")
        .map(|offset| drawer_start + offset + "</dialog>".len())
        .expect("#local-client-connect-drawer closing tag must exist");
    let connect_drawer_html = &index_html[drawer_start..drawer_end];
    assert!(
        connect_drawer_html.contains("本机客户端接入")
            && connect_drawer_html.contains("当前筛选下没有可接入的模型")
            && connect_drawer_html.contains("查看全部来源")
            && connect_drawer_html.contains("<label class=\"client-connect-field-label\" for=\"client-connect-model-trigger\">模型</label>")
            && connect_drawer_html.contains("id=\"client-connect-model-trigger\"")
            && connect_drawer_html.contains("id=\"client-connect-copy-model\"")
            && connect_drawer_html.contains("<dt>推荐客户端</dt>")
            && connect_drawer_html.contains("<dt>客户端基础地址</dt>")
            && !connect_drawer_html.contains("<dt>模型 ID</dt>")
            && !connect_drawer_html.contains("id=\"client-connect-model-id\"")
            && connect_drawer_html.contains("<dt>本地网关密钥</dt>")
            && connect_drawer_html.contains("aria-label=\"显示本地网关密钥\"")
            && connect_drawer_html.contains("aria-label=\"复制本地网关密钥\"")
            && connect_drawer_html.contains("请在推荐客户端中填写以上配置。")
            && !connect_drawer_html.contains('·'),
        "#local-client-connect-drawer must include all 4 ordered fields (model trigger + inline copy, recommended client, base URL, local key), empty-state reset, note, and zero decorative middle dots"
    );

    // 3. Consistent polish verbs and zero decorative middle dots in index.html
    assert!(
        connections_js.contains("测试连接")
            && connections_js.contains("调试模型")
            && connections_js.contains("添加本地模型")
            && connections_js.contains("服务地址")
            && connections_js.contains("添加来源")
            && connections_js.contains("resolveLocalClientGuide")
            && connections_js.contains("syncLocalCatalog")
            && connections_js.contains("openClientConnect")
            && !connections_js.contains("origin + '/v1beta'")
            && !connections_js.contains("origin + \"/v1beta\""),
        "connections.js must use polished verbs and family-first resolveLocalClientGuide without appending /v1beta for Gemini"
    );
    assert!(
        !index_html.contains('·'),
        "index.html must not contain residual decorative · middle dots"
    );
    assert!(
        workspace_css.contains("#local-client-connect-drawer")
            && workspace_css.contains("#open-client-connect-btn")
            && !workspace_css.contains(".local-access-card"),
        "workspace.css must style #local-client-connect-drawer and #open-client-connect-btn and drop dead .local-access-card rules"
    );

    // 4. Wave 2 copy, naming, terminology & middle-dot zeroing contract across all shipped WebUI assets
    let oauth_callback_html = include_str!("../../web/oauth-callback.html");
    let desktop_account_js = include_str!("../../web/desktop-account.js");
    let drawer_js = include_str!("../../web/drawer.js");
    let request_history_js = include_str!("../../web/request-history.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let vm_monitor_js = include_str!("../../web/vm-monitor.js");

    for (asset_name, content) in [
        ("index.html", index_html),
        ("workspace.js", workspace_js),
        ("vm.html", vm_html),
        ("oauth-callback.html", oauth_callback_html),
        ("navigation.js", navigation_js),
        ("desktop.js", desktop_js),
        ("desktop-account.js", desktop_account_js),
        ("drawer.js", drawer_js),
        ("launcher.js", launcher_js),
        ("connections.js", connections_js),
        ("request-history.js", request_history_js),
        ("terminal.js", terminal_js),
        ("visuals.js", visuals_js),
        ("vm-monitor.js", vm_monitor_js),
    ] {
        for retired in [
            "CAT 托管",
            "托管出口",
            "私有通道",
            "席位已过期",
            "严格锁",
            "CAT 门户",
            "返回连接类型",
            "更换连接类型",
            "连接名称",
            "启用此连接",
            "移除连接",
            "已配置连接",
            "模型连接",
            "全部连接",
            "模型 / 连接",
            "运行总览",
            "打开启动台",
            "接入 Ollama",
            "Ollama 服务地址",
            "AGY 账号",
            "AGY OAuth",
            "启动 AGY",
            "AGY-US-01",
            "添加 AGY 账号",
            "AGY 接入方式",
        ] {
            assert!(
                !content.contains(retired),
                "{asset_name} must not regress retired Wave 2 copy {retired:?}"
            );
        }
        let cleaned_for_dots = if asset_name == "connections.js" {
            content.replace("/\\s*·\\s*/g", "")
        } else {
            content.to_owned()
        };
        assert!(
            !cleaned_for_dots.contains('·'),
            "{asset_name} must not contain decorative · middle dots"
        );
    }

    assert!(
        index_html.contains("Antigravity <span class=\"tool-badge-sub\">Google</span>")
            && index_html.contains("<strong>Antigravity 账号</strong>")
            && index_html.contains("网络出口：固定出口")
            && index_html.contains("返回来源类型")
            && index_html.contains("来源名称")
            && connections_js.contains("Antigravity OAuth")
            && connections_js.contains("暂不支持 Google OAuth 直接登录")
            && launcher_js.contains("Antigravity")
            && terminal_js.contains("Antigravity"),
        "Shipped WebUI assets must enforce Antigravity, 固定出口, 来源 terminology, and clean Google OAuth hint matcher"
    );
}

#[test]
fn launcher_searchable_model_picker_filters_utility_models_and_deduplicates_groups() {
    let index_html = include_str!("../../web/index.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let launcher_js = include_str!("../../web/launcher.js");
    let connections_js = include_str!("../../web/connections.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Launcher upgrades raw select to searchable combobox while keeping hidden <select id="launcher-model">
    assert!(
        index_html.contains("id=\"launcher-model-field\"")
            && index_html.contains("<select id=\"launcher-model\" aria-label=\"启动模型\" hidden>")
            && index_html.contains("id=\"launcher-model-picker\"")
            && index_html.contains("id=\"launcher-model-trigger\"")
            && index_html.contains("id=\"launcher-model-panel\"")
            && index_html.contains("id=\"launcher-model-search\"")
            && index_html.contains("id=\"launcher-model-results\"")
            && workspace_js.contains("window.modelcatLauncher?.onHide?.()"),
        "index.html and workspace.js must mount the searchable #launcher-model-picker alongside hidden #launcher-model and call onHide()"
    );

    // 2. Non-chat & IDE-internal utility models are filtered in both Launcher and Trial/Client-Connect pickers
    assert!(
        workspace_js.contains("window.modelcatNonChatFilters = s.non_chat_filters ?? null;"),
        "workspace.js must propagate CAT SSOT non_chat_filters onto window.modelcatNonChatFilters before syncing pickers"
    );
    for (name, js) in [("launcher.js", launcher_js), ("connections.js", connections_js)] {
        assert!(
            js.contains("isNonChatUtilityModel")
                && js.contains("modelcatNonChatFilters")
                && js.contains("tab_")
                && js.contains("nano-banana")
                && js.contains("compareModelsByPriority"),
            "{name} must consume shared window.modelcatNonChatFilters SSOT, keep offline fallback, and sort newest/flagship models first"
        );
    }

    // 3. Deduplication (pin only for >=2 local accounts, omit self-loopback my/<bare>) & WKWebView mousedown guard
    assert!(
        launcher_js.contains("localAccountCountByModel")
            && launcher_js.contains("localBareToValue")
            && launcher_js.contains("preventModelPickerBlurWhileOpen")
            && launcher_js.contains("未找到匹配的模型")
            && launcher_js.contains("onHide()"),
        "launcher.js must deduplicate single-account pin/loopback groups, guard WKWebView mousedown, and close on hide"
    );

    // 4. Styling aligns trigger height (36px) with #launcher-terminal-select and supports upward placement
    assert!(
        workspace_css.contains("#launcher-model-trigger")
            && workspace_css.contains("#launcher-model-panel[data-placement=\"top\"]")
            && workspace_css.contains(".launcher-model-badge[data-tone=\"free\"]")
            && workspace_css.contains(".launcher-model-badge[data-tone=\"paid\"]"),
        "workspace.css must style #launcher-model-picker with 36px trigger, badges, and upward flip"
    );
}

#[test]
fn terminal_multiview_grid_layout_splitters_zoom_and_stream_invariants() {
    let index_html = include_str!("../../web/index.html");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Toolbar switcher, popover menu, and zoom restore button live in #term-tabbar
    assert!(
        index_html.contains("id=\"term-layout-btn\"")
            && index_html.contains("id=\"term-layout-menu\"")
            && index_html.contains("id=\"term-zoom-restore\""),
        "index.html must expose #term-layout-btn, #term-layout-menu, and #term-zoom-restore"
    );

    // 2. All 6 layout presets, persistence key, multi-stream grid check, zoom/swap, and DOM parking
    for expected in [
        "modelcat.terminal.layout.v1",
        "单屏",
        "左右双屏",
        "上下双屏",
        "四宫格",
        "六宫格",
        "九宫格",
        "重置比例",
        "term-pane-parking",
        "isSessionInGrid",
        "swapSlots",
        "toggleZoomForSlot",
        "resetWeightsToEqual",
        "term-splitter-col",
        "term-splitter-row",
        "term-splitter-corner",
    ] {
        assert!(
            terminal_js.contains(expected),
            "terminal.js must include multi-pane grid capability {expected:?}"
        );
    }

    // 3. Zero native alert/confirm/prompt dialogs and zero decorative middle dots
    assert!(
        !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains('·'),
        "terminal.js must never use native browser dialogs or decorative middle dots"
    );

    // 4. CSS defines grid stage, hairline splitters, responsive slot proxy badge, and drag-swap cue
    for css_selector in [
        ".term-layout-menu",
        ".term-stage[data-multipane=\"true\"]",
        ".term-splitter-col",
        ".term-splitter-row",
        ".term-splitter-corner",
        ".term-slot-head",
        ".term-slot[data-drag-over=\"true\"]::after",
        "@container (max-width: 240px)",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define multi-pane terminal styling {css_selector:?}"
        );
    }
}

#[test]
fn desktop_smart_cmd_w_close_shortcut_invariants() {
    let desktop_rs = include_str!("../desktop.rs");
    let desktop_js = include_str!("../../web/desktop.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_js = include_str!("../../web/workspace.js");

    // 1. Native desktop menu replaces default CloseWindow with desktop-close, exposes hide_main_window,
    // and installs native AppKit Cmd+W shortcut monitoring alongside Cmd+Q.
    let quit_shortcut_m = include_str!("../quit_shortcut.m");
    for expected in [
        "\"desktop-close\"",
        "\"Cmd+W\"",
        "fn hide_main_window",
        "fn handle_desktop_close",
        "is_predefined_close_window",
        "WINDOW_SUBMENU_ID",
        "window.modelcatHandleCloseShortcut?.()",
        "modelcat_install_desktop_shortcuts",
    ] {
        assert!(
            desktop_rs.contains(expected),
            "desktop.rs must include smart Cmd+W handler contract {expected:?}"
        );
    }
    for expected in [
        "modelcat_install_desktop_shortcuts",
        "isCloseKeyEvent",
        "NSWindowDidExitFullScreenNotification",
        "NSWindowStyleMaskFullScreen",
        "dispatch_async(dispatch_get_main_queue()",
    ] {
        assert!(
            quit_shortcut_m.contains(expected),
            "quit_shortcut.m must include native Cmd+W & deferred fullscreen-exit contract {expected:?}"
        );
    }

    // 2. Host bridges Cmd+W to guest terminal on terminal page and falls back to hide_main_window
    for expected in [
        "window.modelcatHandleCloseShortcut",
        "shortcut-close-terminal",
        "shortcut-close-terminal-result",
        "hide_main_window",
    ] {
        assert!(
            desktop_js.contains(expected),
            "desktop.js must include smart Cmd+W host contract {expected:?}"
        );
    }

    // 3. Guest workspace.js forwards shortcut-close-terminal to modelcatTerminal.closeFocusedSession
    assert!(
        workspace_js.contains("shortcut-close-terminal")
            && workspace_js.contains("shortcut-close-terminal-result")
            && workspace_js.contains("closeFocusedSession"),
        "workspace.js must bridge shortcut-close-terminal to modelcatTerminal.closeFocusedSession"
    );

    // 4. Terminal exposes closeFocusedSession with dedup guard and zero middle dots
    assert!(
        terminal_js.contains("closeFocusedSession")
            && terminal_js.contains("CLOSE_SHORTCUT_DEDUP_MS")
            && terminal_js.contains("closingSessionIds")
            && !terminal_js.contains('·'),
        "terminal.js must expose closeFocusedSession with dedup/in-flight guards and zero middle dots"
    );
}

#[test]
fn terminal_inline_quick_launch_overlay_and_launcher_bridge_invariants() {
    let index_html = include_str!("../../web/index.html");
    let launcher_js = include_str!("../../web/launcher.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Markup: toolbar quick-launch button, empty CTA, and scoped overlay inside #terminal-workspace
    for expected in [
        "id=\"term-quick-launch-btn\"",
        "id=\"term-quick-launch\"",
        "id=\"term-ql-title\"",
        "id=\"term-ql-tools\"",
        "id=\"term-ql-dir\"",
        "id=\"term-ql-choose-dir\"",
        "id=\"term-ql-recent-dirs\"",
        "id=\"term-ql-model-trigger\"",
        "id=\"term-ql-model-panel\"",
        "id=\"term-ql-model-search\"",
        "id=\"term-ql-model-results\"",
        "id=\"term-ql-cli-missing\"",
        "id=\"term-ql-error\"",
        "id=\"term-ql-skip-permissions\"",
        "id=\"term-ql-open-launcher\"",
        "id=\"term-ql-cancel\"",
        "id=\"term-ql-submit\"",
        "id=\"term-empty-open-launcher\" class=\"primary\" data-icon=\"play\">启动工具</button>",
    ] {
        assert!(
            index_html.contains(expected),
            "index.html must include in-terminal quick-launch markup {expected:?}"
        );
    }

    let term_ws_start = index_html
        .find("id=\"terminal-workspace\"")
        .expect("index.html must contain #terminal-workspace");
    let term_ql_pos = index_html
        .find("id=\"term-quick-launch\"")
        .expect("index.html must contain #term-quick-launch");
    let term_ws_end = index_html[term_ws_start..]
        .find("</section>")
        .map(|offset| term_ws_start + offset)
        .expect("#terminal-workspace must have closing </section>");
    assert!(
        term_ql_pos > term_ws_start && term_ql_pos < term_ws_end,
        "#term-quick-launch must be scoped directly inside #terminal-workspace"
    );

    // 2. Launcher exposes headless SSOT quick-launch bridge without clobbering external terminal preference
    for expected in [
        "getQuickLaunchState",
        "prepareQuickLaunch",
        "setQuickLaunchTool",
        "setQuickLaunchProjectDir",
        "pickQuickLaunchDir",
        "setQuickLaunchModel",
        "setQuickLaunchSkipPermissions",
        "setTerminalDefaultProxy",
        "launchEmbeddedFromQuickLaunch",
        "subscribeQuickLaunch",
        "resolveLaunchProxyEnabled",
    ] {
        assert!(
            launcher_js.contains(expected),
            "launcher.js must expose quick-launch bridge capability {expected:?}"
        );
    }

    // 3. Terminal overlay controller wires entry points, slot targeting, Cmd+W / Esc dismiss, and zero page jump
    for expected in [
        "openQuickLaunch",
        "closeQuickLaunch",
        "submitQuickLaunch",
        "resolveToolbarQuickLaunchSlot",
        "launchEmbeddedFromQuickLaunch",
        "启动工具",
        "在窗格 ",
        "quickLaunchOpen",
    ] {
        assert!(
            terminal_js.contains(expected),
            "terminal.js must implement in-terminal quick-launch capability {expected:?}"
        );
    }

    // 4. Zero forbidden strings (免费, 自有免费, native dialogs, decorative middle dot)
    assert!(
        !terminal_js.contains("免费")
            && !terminal_js.contains("自有免费")
            && !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains('·'),
        "terminal.js must never contain misleading 免费 labels, native dialogs, or decorative middle dots"
    );
    assert!(
        !launcher_js.contains("自有免费")
            && !launcher_js.contains("免费")
            && !launcher_js.contains("window.confirm")
            && !launcher_js.contains("window.alert")
            && !launcher_js.contains("window.prompt"),
        "launcher.js must never contain misleading 免费 labels or native dialogs"
    );

    // 5. CSS defines scoped overlay, Light/Dark backdrop scrim, compact card, and unclipped model picker panel
    for css_selector in [
        ".term-quick-launch",
        ".term-ql-backdrop",
        ":root[data-theme=\"dark\"] .term-ql-backdrop",
        ".term-ql-card",
        ".term-ql-tools",
        ".term-ql-model-trigger",
        ".term-ql-model-panel",
        ".term-ql-foot",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define quick-launch overlay styling {css_selector:?}"
        );
    }
}

#[test]
fn terminal_file_preview_drawer_and_clipboard_image_ui_contracts() {
    let index_html = include_str!("../../web/index.html");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_css = include_str!("../../web/workspace.css");

    for expected_id in [
        "id=\"term-files-btn\"",
        "id=\"term-workspace-body\"",
        "id=\"term-preview-resizer\"",
        "id=\"term-preview-drawer\"",
        "id=\"term-preview-browser\"",
        "id=\"term-preview-tab-artifacts\"",
        "id=\"term-preview-tab-workspace\"",
        "id=\"term-preview-artifacts-count\"",
        "id=\"term-preview-workspace-bar\"",
        "id=\"term-preview-detail\"",
        "id=\"term-preview-filter-all\"",
        "id=\"term-preview-filter-images\"",
        "id=\"term-preview-search\"",
        "id=\"term-preview-open-external\"",
        "id=\"term-preview-download\"",
        "id=\"term-preview-copy\"",
    ] {
        assert!(
            index_html.contains(expected_id),
            "index.html must include file preview drawer element {expected_id:?}"
        );
    }
    assert!(
        !index_html.contains("id=\"term-preview-insert\""),
        "index.html must not include removed #term-preview-insert header button"
    );

    for expected_cap in [
        "/api/terminal/files",
        "/api/terminal/file-content",
        "/api/terminal/clipboard-image",
        "createObjectURL",
        "revokeObjectURL",
        "registerLinkProvider",
        "renderSafeMarkdown",
        "handleClipboardImageFile",
        "modelcat.terminal.previewWidth",
        "已保存截图并填入路径",
        "粘贴截图",
        "终端输出",
        "适应屏幕",
        "全屏预览",
        "allow-scripts",
        "term-json-tree",
        "scrollToBottom",
    ] {
        assert!(
            terminal_js.contains(expected_cap),
            "terminal.js must implement file preview / clipboard paste capability {expected_cap:?}"
        );
    }

    // Security invariants: no decorative middle dot, no native dialogs, no token in img src query
    assert!(
        !terminal_js.contains('·')
            && !terminal_js.contains("window.confirm")
            && !terminal_js.contains("window.alert")
            && !terminal_js.contains("window.prompt")
            && !terminal_js.contains("?token="),
        "terminal.js must uphold UI and auth security invariants"
    );

    for css_selector in [
        ".term-workspace-body",
        ".term-preview-resizer",
        ".term-preview-drawer",
        ".term-preview-image-canvas",
        ".term-preview-markdown",
        ".term-preview-code",
        ".term-preview-binary-card",
        ".term-stage[data-image-drop=\"true\"]::after",
    ] {
        assert!(
            workspace_css.contains(css_selector),
            "workspace.css must define file preview drawer selector {css_selector:?}"
        );
    }
}

#[test]
fn terminal_agent_semantic_states_rollup_toast_and_jump_palette_invariants() {
    let index_html = include_str!("../../web/index.html");
    let terminal_js = include_str!("../../web/terminal.js");
    let navigation_js = include_str!("../../web/navigation.js");
    let desktop_js = include_str!("../../web/desktop.js");
    let workspace_css = include_str!("../../web/workspace.css");

    for html_marker in [
        "id=\"term-jump-btn\"",
        "id=\"term-jump-palette\"",
        "id=\"term-jp-input\"",
        "id=\"term-jp-filters\"",
        "id=\"term-jp-list\"",
        "id=\"term-attention-toast\"",
        "id=\"term-info-state-pill\"",
    ] {
        assert!(
            index_html.contains(html_marker),
            "index.html must include agent-aware workspace element {html_marker:?}"
        );
    }

    for term_cap in [
        "/ack",
        "acknowledgeSession",
        "effectiveAgentState",
        "openJumpPalette",
        "toggleJumpPalette",
        "closeTransientOverlay",
        "showAttentionToast",
        "blockedCount",
        "doneCount",
        "workingCount",
        "待确认",
        "已完成",
        "运行中",
        "新建 Shell 终端",
        "启动 AI 工具…",
    ] {
        assert!(
            terminal_js.contains(term_cap),
            "terminal.js must implement agent semantic capability {term_cap:?}"
        );
    }

    assert!(
        navigation_js.contains("blockedCount")
            && navigation_js.contains("doneCount")
            && navigation_js.contains("个待确认")
            && navigation_js.contains("个已完成"),
        "navigation.js must render attention rollup badge and tooltip"
    );

    assert!(
        desktop_js.contains("blockedCount")
            && desktop_js.contains("doneCount")
            && desktop_js.contains("shortcut-action")
            && desktop_js.contains("shortcuts-config")
            && desktop_js.contains("host-pointer-release"),
        "desktop.js must bridge attention counts, custom shortcuts, and pointer-release guard to guest"
    );

    for css_sel in [
        ".term-state-pill[data-agent-state=\"blocked\"]",
        ".term-state-pill[data-agent-state=\"done\"]",
        ".term-slot[data-agent-state=\"blocked\"] .term-slot-head",
        ".sidebar-term-count[data-attention=\"blocked\"]",
        ".sidebar-term-count[data-attention=\"done\"]",
        ".term-jump-palette",
        ".term-attention-toast",
    ] {
        assert!(
            workspace_css.contains(css_sel),
            "workspace.css must style agent state / jump palette / toast selector {css_sel:?}"
        );
    }
}

#[test]
fn terminal_sticky_selection_right_edge_fit_and_custom_shortcuts_invariants() {
    let vm_html = include_str!("../../web/vm.html");
    let workspace_js = include_str!("../../web/workspace.js");
    let desktop_js = include_str!("../../web/desktop.js");
    let terminal_js = include_str!("../../web/terminal.js");
    let workspace_css = include_str!("../../web/workspace.css");

    // 1. Settings -> Shortcuts panel structure & zero decorative middle dots in panel
    for marker in [
        "id=\"settings-tab-shortcuts\"",
        "id=\"settings-panel-shortcuts\"",
        "id=\"host-new-tab-action\"",
        "id=\"host-shortcuts-reset-all\"",
        "id=\"host-shortcuts-conflict\"",
        "id=\"host-shortcuts-list\"",
        "id=\"host-shortcuts-builtin-list\"",
    ] {
        assert!(
            vm_html.contains(marker),
            "vm.html must contain shortcuts settings marker {marker:?}"
        );
    }

    // 2. Host <-> Guest bridge for pointer release, shortcuts config sync, and action dispatch
    for marker in [
        "host-pointer-release",
        "shortcuts-config",
        "shortcut-action",
    ] {
        assert!(
            workspace_js.contains(marker),
            "workspace.js must handle host message {marker:?}"
        );
        assert!(
            desktop_js.contains(marker),
            "desktop.js must emit host message {marker:?}"
        );
    }

    // 3. Terminal sticky-selection guard & custom shortcuts implementation
    for marker in [
        "finishStuckTerminalSelection",
        "mouseDownInTerminal",
        "releasePointerSelection",
        "setShortcutsConfig",
        "handleShortcutAction",
        "switchToTabByNumber",
        "cycleTerminalTab",
        "modelcat.shortcuts.v1",
    ] {
        assert!(
            terminal_js.contains(marker),
            "terminal.js must implement {marker:?}"
        );
    }

    // 4. Right-edge unclipped container + shortcuts panel CSS
    assert!(
        workspace_css.contains(".term-pane-inner {\n    position: relative;\n    width: 100%;\n    height: 100%;\n    overflow: visible;\n}"),
        "workspace.css must keep .term-pane-inner overflow: visible so rightmost glyphs never clip"
    );
    assert!(
        workspace_css.contains(".shortcut-keycap-btn")
            && workspace_css.contains(".shortcut-conflict-banner"),
        "workspace.css must style custom shortcut recorder and conflict banner"
    );
}

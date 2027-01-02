/* Zalize Analytics v9.0 — Product Analytics UI Views (Events/Props, Funnels/Paths, Retention/Cohorts/Persons, AI Analyst) */
(() => {
  const C = window.__Z_CTX;
  if (!C) return;
  const { $, $$, DATA, state, apiUrl, esc, fmtNum, fmtDurSec, handleAuthStatus, formatLocalTime, bindTabs } = C;
  const canOps = DATA.viewer?.canOps !== false;
  const defPid = DATA.defaultProjectId || "main-site";

  const v9 = {
    telSub: "overview", evProj: "*", evName: "", evProp: "",
    funMode: "funnel", funProj: defPid, funWin: "d7", funBd: "",
    funSteps: [{ label: "首页访问", event: "pageview", pathPrefix: "/" }, { label: "核心行为", event: "pageview", pathPrefix: "" }],
    funSaved: [], pathDir: "forward", pathAnchor: "/",
    cohSub: "retention", cohProj: "*", retUnit: "day", retCohort: "",
    cohorts: [], activeCohort: "identified-users", cmpA: "identified-users", cmpB: "mobile-visitors",
    perKind: "all", perQ: "",
    aiProj: "*", aiWin: "d7", aiMsgs: [], aiBusy: false, insights: [],
  };

  const apiGet = (p) => fetch(apiUrl(p)).then((r) => handleAuthStatus(r) ? null : r.json());
  const apiPost = (p, body, method = "POST") => fetch(apiUrl(p), { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => handleAuthStatus(r) ? null : r.json());

  function populateProjectSelects() {
    const opts = (allowAll) => {
      const head = allowAll ? '<option value="*">全部项目 (Studio-Wide)</option>' : "";
      if (!DATA.items.length) return head + `<option value="${esc(defPid)}">${esc(defPid)}</option>`;
      return head + DATA.majors.map((m) => {
        const list = DATA.items.filter((it) => it.major === m.id);
        return list.length ? `<optgroup label="${esc(m.title)}">${list.map((it) => `<option value="${esc(it.id)}">${esc(it.name)} (${esc(it.id)})</option>`).join("")}</optgroup>` : "";
      }).join("");
    };
    const bindSel = (id, allowAll, curVal, onCh) => {
      const el = $(id); if (!el) return;
      el.innerHTML = opts(allowAll);
      if ([...el.options].some((o) => o.value === curVal)) el.value = curVal;
      else if (el.options.length) el.selectedIndex = 0;
      el.onchange = () => onCh(el.value);
      return el.value;
    };
    v9.funProj = bindSel("fun-proj-select", false, v9.funProj, (v) => { v9.funProj = v; loadFunnelsView(); }) || v9.funProj;
    v9.cohProj = bindSel("coh-proj-select", true, v9.cohProj, (v) => { v9.cohProj = v; loadCohortsView(); }) || "*";
    v9.aiProj = bindSel("ai-proj-select", true, v9.aiProj, (v) => { v9.aiProj = v; }) || "*";
  }

  function renderMdLite(md) {
    return esc(md || "")
      .replace(/^####\s+(.+)$/gm, "<h4>$1</h4>")
      .replace(/^###\s+(.+)$/gm, "<h3>$1</h3>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/^[-*]\s+(.+)$/gm, "<li>$1</li>")
      .replace(/(<li>[\s\S]*?<\/li>)/g, "<ul>$1</ul>")
      .replace(/<\/ul>\n<ul>/g, "")
      .replace(/<\/(h3|h4|ul|li)>\n+/g, "</$1>")
      .replace(/\n{2,}/g, "<br><br>")
      .replace(/\n/g, "<br>");
  }

  /* ── 1. Events Explorer & Live Event Stream (/telemetry sub-tabs) ── */
  function syncTelSub() {
    const isOv = v9.telSub === "overview";
    if ($("tel-ov-body")) $("tel-ov-body").style.display = isOv ? "" : "none";
    if ($("tel-events-root")) $("tel-events-root").style.display = isOv ? "none" : "";
    $$("#tel-sub-tabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-telsub") === v9.telSub));
    if (!isOv) loadEventsExplorer();
  }

  function loadEventsExplorer() {
    const root = $("tel-events-root"); if (!root) return;
    root.innerHTML = '<div class="pd-loading">正在查询 D1 事件属性与实时事件流...</div>';
    const qs = new URLSearchParams({ id: v9.evProj, win: state.telOvWin || "d7", event: v9.evName, prop: v9.evProp, limit: "50" });
    apiGet("/api/events.json?" + qs.toString()).then((res) => {
      if (!res?.ok) { root.innerHTML = `<div class="pd-notice">事件查询失败：${esc(res?.error || "unavailable")}</div>`; return; }
      const projOpts = '<option value="*">全部项目</option>' + DATA.items.slice(0, 80).map((it) => `<option value="${esc(it.id)}"${it.id === v9.evProj ? " selected" : ""}>${esc(it.name)}</option>`).join("");
      const evOpts = '<option value="">全部事件</option>' + (res.events || []).map((e) => `<option value="${esc(e.name)}"${e.name === v9.evName ? " selected" : ""}>${esc(e.name)} (${fmtNum(e.count)})</option>`).join("");
      const propOpts = '<option value="">选择属性键拆解...</option>' + (res.propKeys || []).map((k) => `<option value="${esc(k)}"${k === v9.evProp ? " selected" : ""}>props.${esc(k)}</option>`).join("");
      const toolbar = `<div class="v9-bar"><select class="select-ctl" id="ev-proj-sel">${projOpts}</select><select class="select-ctl" id="ev-name-sel">${evOpts}</select>${v9.telSub === "events" ? `<select class="select-ctl" id="ev-prop-sel">${propOpts}</select>` : ""}<button type="button" class="btn" id="ev-reload-btn">刷新</button></div>`;

      if (v9.telSub === "events") {
        const evRows = (res.events || []).map((e) => `<tr data-ev-pick="${esc(e.name)}" style="cursor:pointer"><td><span class="proto-pill">${esc(e.name)}</span></td><td class="r">${fmtNum(e.count)}</td><td class="r">${fmtNum(e.uv)}</td></tr>`).join("") || '<tr><td colspan="3" class="panel-meta-muted">当前窗口暂无事件</td></tr>';
        const pbMax = Math.max(1, ...(res.propBreakdown || []).map((b) => b.count));
        const pbHtml = res.propBreakdown?.length
          ? res.propBreakdown.map((b) => `<div class="pd-kv-row"><span class="pd-kv-name">${esc(b.value)}</span><span class="geo-bar"><span class="geo-fill" style="width:${Math.max(5, Math.round((b.count / pbMax) * 100))}%"></span></span><span class="pd-num">${fmtNum(b.count)}</span><span class="pd-num-muted">${fmtNum(b.uv)} UV</span></div>`).join("")
          : `<div class="panel-meta-muted">${res.propKeys?.length ? "请选择上方属性键（如 " + esc(res.propKeys.slice(0, 4).join(", ")) + "）查看分布" : "当前筛选事件暂无结构化 props_json 属性"}</div>`;
        root.innerHTML = toolbar + `<div class="v9-grid-2"><section class="panel"><div class="panel-head"><span class="panel-title">事件频次与去重用户（点击筛选）</span><span class="panel-meta-muted">${res.events?.length || 0} 类</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>事件名</th><th class="r">总次数</th><th class="r">去重用户</th></tr></thead><tbody>${evRows}</tbody></table></div></section><section class="panel"><div class="panel-head"><span class="panel-title">事件属性拆解${v9.evProp ? ` · props.${esc(v9.evProp)}` : ""}</span><span class="panel-meta-muted">json_extract</span></div><div class="pd-mini-list">${pbHtml}</div></section></div>`;
      } else {
        const rows = (res.stream || []).map((s) => `<tr><td><span class="proto-pill">${esc(s.event)}</span></td><td>${esc(s.projectName)}</td><td style="font-family:var(--font-mono);font-size:11.5px">${esc(s.path)}</td><td><button type="button" class="mini-btn is-inspect" data-open-person="${esc(s.personId)}">${esc(s.externalUserId || s.personId.slice(0, 14))}</button></td><td style="font-family:var(--font-mono);font-size:11px;color:var(--text-3)">${esc(Object.keys(s.props || {}).length ? JSON.stringify(s.props).slice(0, 60) : (s.durationMs ? fmtDurSec(s.durationMs / 1000) : "-"))}</td><td class="r" style="color:var(--text-4)">${esc(formatLocalTime(new Date(s.ts * 1000).toISOString()).replace(" 本地", ""))}</td></tr>`).join("") || '<tr><td colspan="6" class="panel-meta-muted">暂无实时事件</td></tr>';
        root.innerHTML = toolbar + `<section class="panel"><div class="panel-head"><span class="panel-title">实时事件流（点击用户查看完整时间轴）</span><span class="panel-meta-muted">最新 ${res.stream?.length || 0} 条</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>事件</th><th>项目</th><th>路径</th><th>用户</th><th>属性 / 停留</th><th class="r">时间</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
      }
      if ($("ev-proj-sel")) $("ev-proj-sel").onchange = (e) => { v9.evProj = e.target.value; loadEventsExplorer(); };
      if ($("ev-name-sel")) $("ev-name-sel").onchange = (e) => { v9.evName = e.target.value; v9.evProp = ""; loadEventsExplorer(); };
      if ($("ev-prop-sel")) $("ev-prop-sel").onchange = (e) => { v9.evProp = e.target.value; loadEventsExplorer(); };
      if ($("ev-reload-btn")) $("ev-reload-btn").onclick = loadEventsExplorer;
      root.onclick = (e) => {
        const ep = e.target.closest("[data-ev-pick]"); if (ep) { v9.evName = ep.getAttribute("data-ev-pick"); v9.evProp = ""; loadEventsExplorer(); return; }
        const op = e.target.closest("[data-open-person]"); if (op) openPersonDrawer(op.getAttribute("data-open-person"));
      };
    });
  }
  bindTabs("tel-sub-tabs", "data-telsub", (v) => { v9.telSub = v; syncTelSub(); });

  /* ── 2. Funnels & User Paths (/funnels) ── */
  function loadFunnelsView() {
    const root = $("funnels-root"); if (!root) return;
    if (v9.funMode === "paths") return renderPathsView();
    apiGet(`/api/funnels.json?id=${encodeURIComponent(v9.funProj)}`).then((saved) => {
      v9.funSaved = saved?.funnels || [];
      renderFunnelBuilder();
      runCurrentFunnel();
    });
  }

  function renderFunnelBuilder() {
    const root = $("funnels-root"); if (!root) return;
    const savedChips = v9.funSaved.map((f) => `<button type="button" class="chip" data-load-funnel="${esc(f.id)}">${esc(f.name)} (${f.steps?.length || 0}步)</button>`).join("");
    const stepRows = v9.funSteps.map((s, i) => `<div class="v9-step-row"><span class="v9-step-num">#${i + 1}</span><input class="v9-input" data-fstep="${i}" data-fk="label" value="${esc(s.label)}" placeholder="步骤名称"><input class="v9-input" data-fstep="${i}" data-fk="event" value="${esc(s.event)}" placeholder="事件名 (如 pageview)"><input class="v9-input" data-fstep="${i}" data-fk="pathPrefix" value="${esc(s.pathPrefix || "")}" placeholder="路径前缀 (可选, 如 /editor)">${v9.funSteps.length > 2 ? `<button type="button" class="mini-btn" data-del-step="${i}">删</button>` : "<span></span>"}</div>`).join("");
    root.innerHTML = `<div class="v9-stack"><section class="panel"><div class="panel-head"><span class="panel-title">转化漏斗编排器</span><div class="top-actions"><select class="select-ctl" id="fun-bd-sel"><option value="">不拆解维度</option><option value="device"${v9.funBd === "device" ? " selected" : ""}>按终端设备</option><option value="utm_source"${v9.funBd === "utm_source" ? " selected" : ""}>按 UTM 来源</option><option value="referrer_host"${v9.funBd === "referrer_host" ? " selected" : ""}>按引流域名</option><option value="country"${v9.funBd === "country" ? " selected" : ""}>按国家地区</option></select><button type="button" class="btn" id="btn-add-step">+ 添加步骤</button><button type="button" class="btn btn-primary" id="btn-run-funnel">运行漏斗</button></div></div>${savedChips ? `<div class="v9-bar"><span class="panel-meta-muted">已保存漏斗：</span>${savedChips}</div>` : ""}<div class="v9-stack" style="gap:8px" id="fun-steps-box">${stepRows}</div>${canOps ? '<div class="v9-bar" style="margin-top:12px;margin-bottom:0"><input class="v9-input" id="fun-save-name" placeholder="漏斗名称 (保存后可一键复看)"><button type="button" class="btn" id="btn-save-funnel">保存漏斗</button><span class="panel-meta-muted" id="fun-save-msg"></span></div>' : ""}</section><div id="fun-result-box"><div class="pd-loading">正在计算漏斗转化...</div></div></div>`;
    $("fun-bd-sel").onchange = (e) => { v9.funBd = e.target.value; runCurrentFunnel(); };
    $("btn-add-step").onclick = () => { if (v9.funSteps.length < 8) { v9.funSteps.push({ label: `步骤 ${v9.funSteps.length + 1}`, event: "pageview", pathPrefix: "" }); renderFunnelBuilder(); } };
    $("btn-run-funnel").onclick = runCurrentFunnel;
    if ($("btn-save-funnel")) $("btn-save-funnel").onclick = () => {
      const name = ($("fun-save-name")?.value || "").trim();
      if (!name) return;
      const id = (v9.funProj + "-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 40) + "-" + Date.now().toString(36).slice(-3);
      apiPost("/api/funnels", { id, name, projectId: v9.funProj, steps: v9.funSteps }).then((r) => {
        if ($("fun-save-msg")) $("fun-save-msg").textContent = r?.ok ? "✓ 已保存" : `✗ ${r?.error || "失败"}`;
        if (r?.ok) loadFunnelsView();
      });
    };
    root.oninput = (e) => {
      const inp = e.target.closest("[data-fstep]");
      if (inp) v9.funSteps[+inp.getAttribute("data-fstep")][inp.getAttribute("data-fk")] = inp.value;
    };
    root.onclick = (e) => {
      const ds = e.target.closest("[data-del-step]");
      if (ds) { v9.funSteps.splice(+ds.getAttribute("data-del-step"), 1); renderFunnelBuilder(); return; }
      const lf = e.target.closest("[data-load-funnel]");
      if (lf) { const hit = v9.funSaved.find((x) => x.id === lf.getAttribute("data-load-funnel")); if (hit) { v9.funSteps = hit.steps.map((s) => ({ ...s })); renderFunnelBuilder(); runCurrentFunnel(); } }
    };
  }

  function runCurrentFunnel() {
    const box = $("fun-result-box"); if (!box) return;
    box.innerHTML = '<div class="pd-loading">正在执行多步漏斗计算...</div>';
    apiPost("/api/funnels/run", { projectId: v9.funProj, win: v9.funWin, breakdown: v9.funBd, steps: v9.funSteps }).then((res) => {
      if (!res?.ok) { box.innerHTML = `<div class="pd-notice">漏斗计算失败：${esc(res?.error || "error")}</div>`; return; }
      const stages = (res.steps || []).map((st) => `<div class="v9-funnel-stage"><div><strong>${st.index + 1}. ${esc(st.label)}</strong><div class="panel-meta-muted">${esc(st.event)}${st.pathPrefix ? " · " + esc(st.pathPrefix) : ""}</div></div><div class="v9-bar-track"><div class="v9-bar-fill is-ok" style="width:${Math.max(2, st.overallConvPct)}%"></div><span class="v9-bar-lbl">${fmtNum(st.users)} 人 · 总转化 ${st.overallConvPct}%</span></div><div style="text-align:right;font-family:var(--font-mono);font-size:11.5px"><div>${st.index === 0 ? "入口基数" : `步转化 ${st.stepConvPct}%`}</div><div class="panel-meta-muted">${st.index === 0 ? "" : `流失 ${fmtNum(st.dropoff)} · 中位 ${fmtDurSec(st.medianSec)}`}</div></div></div>`).join("");
      const bdTable = res.breakdown?.length ? `<section class="panel"><div class="panel-head"><span class="panel-title">分维度漏斗对比 (${esc(v9.funBd)})</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>分组</th>${res.steps.map((s, i) => `<th class="r">步 ${i + 1}</th>`).join("")}<th class="r">总转化</th></tr></thead><tbody>${res.breakdown.map((b) => `<tr><td>${esc(b.segment)}</td>${b.steps.map((c) => `<td class="r">${fmtNum(c)}</td>`).join("")}<td class="r" style="color:var(--ok)">${b.overallConvPct}%</td></tr>`).join("")}</tbody></table></div></section>` : "";
      box.innerHTML = `<div class="v9-stack"><section class="panel"><div class="panel-head"><span class="panel-title">漏斗总转化率：${res.overallConvPct}%</span><span class="panel-meta-muted">${res.sampled ? "抽样前 10 万条" : "全量精确计算"}</span></div>${stages}</section>${bdTable}</div>`;
    });
  }

  function renderPathsView() {
    const root = $("funnels-root"); if (!root) return;
    root.innerHTML = `<div class="v9-stack"><section class="panel"><div class="v9-bar" style="margin-bottom:0"><select class="select-ctl" id="path-dir-sel"><option value="forward"${v9.pathDir === "forward" ? " selected" : ""}>向后流转（从入口出发）</option><option value="backward"${v9.pathDir === "backward" ? " selected" : ""}>向前溯源（到达目标之前）</option></select><input class="v9-input" id="path-anchor-inp" value="${esc(v9.pathAnchor)}" placeholder="锚点路径或 [ev] 事件名"><button type="button" class="btn btn-primary" id="btn-run-paths">分析路径</button></div></section><div id="paths-result"><div class="pd-loading">正在构建会话流转图...</div></div></div>`;
    const run = () => {
      v9.pathDir = $("path-dir-sel").value; v9.pathAnchor = $("path-anchor-inp").value.trim() || "/";
      apiGet(`/api/paths.json?id=${encodeURIComponent(v9.funProj)}&win=${encodeURIComponent(v9.funWin)}&direction=${encodeURIComponent(v9.pathDir)}&anchor=${encodeURIComponent(v9.pathAnchor)}`).then((res) => {
        const box = $("paths-result"); if (!box) return;
        if (!res?.ok || !res.edges?.length) { box.innerHTML = '<div class="pd-notice">该锚点下暂无足够的多步流转记录，可切换锚点（如 <code>/</code>）或拉长时间窗口。</div>'; return; }
        const maxU = Math.max(1, ...res.edges.map((e) => e.users));
        box.innerHTML = `<section class="panel"><div class="panel-head"><span class="panel-title">Top 用户流转路径 (${esc(v9.pathDir === "forward" ? "向后" : "向前")} · 锚点 ${esc(v9.pathAnchor)})</span><span class="panel-meta-muted">${res.edges.length} 条边</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>层级</th><th>来源节点</th><th>去向节点</th><th class="r">用户数</th><th class="r">占比</th></tr></thead><tbody>${res.edges.map((e) => `<tr><td><span class="v9-tag">Step ${e.step}</span></td><td style="font-family:var(--font-mono);font-size:11.5px">${esc(e.from)}</td><td style="font-family:var(--font-mono);font-size:11.5px;color:var(--accent-ink)">→ ${esc(e.to)}</td><td class="r">${fmtNum(e.users)}</td><td class="r">${e.pct}%</td></tr>`).join("")}</tbody></table></div></section>`;
      });
    };
    $("btn-run-paths").onclick = run;
    run();
  }
  bindTabs("fun-mode-tabs", "data-funmode", (v, b) => { v9.funMode = v; $$("#fun-mode-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); loadFunnelsView(); });
  bindTabs("fun-win-tabs", "data-funwin", (v, b) => { v9.funWin = v; $$("#fun-win-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); loadFunnelsView(); });

  /* ── 3. Retention, Lifecycle, Cohorts & Person Directory (/cohorts) ── */
  function loadCohortsView() {
    if (v9.cohSub === "retention") return renderRetentionView();
    if (v9.cohSub === "cohorts") return renderCohortManagerView();
    return renderPersonsView();
  }

  function renderRetentionView() {
    const root = $("cohorts-root"); if (!root) return;
    root.innerHTML = '<div class="pd-loading">正在计算队列留存热力图与生命周期...</div>';
    apiGet(`/api/retention.json?id=${encodeURIComponent(v9.cohProj)}&unit=${encodeURIComponent(v9.retUnit)}&cohort=${encodeURIComponent(v9.retCohort)}`).then((res) => {
      if (!res?.ok || !res.available) { root.innerHTML = `<div class="pd-notice">留存数据暂不可用（${esc(res?.reason || res?.error || "请先执行 0003 迁移")}）。</div>`; return; }
      const st = res.stickiness || {}, offs = res.offsets || [];
      const kpis = `<section class="tel-kpi-grid">${[
        ["日活用户 (DAU)", "今日", "", fmtNum(st.dau), "去重 person_id"],
        ["周活用户 (WAU)", "近 7 天", " is-muted", fmtNum(st.wau), `WAU/MAU ${st.wauMauPct || 0}%`],
        ["月活用户 (MAU)", "近 30 天", " is-muted", fmtNum(st.mau), "365天 user_daily 预聚合"],
        ["产品黏性 (DAU/MAU)", "Stickiness", "", `${st.dauMauPct || 0}%`, "衡量高频留存健康度"],
      ].map(([l, t, tc, v, s]) => `<div class="kpi"><div class="kpi-top"><span class="kpi-label">${l}</span><span class="kpi-tag${tc}">${t}</span></div><div class="kpi-val">${v}</div><div class="kpi-sub">${s}</div></div>`).join("")}</section>`;
      const unitLbl = v9.retUnit === "week" ? "W" : "D";
      const rows = (res.matrix || []).map((m) => `<tr><td>${esc(m.cohort)}</td><td>${fmtNum(m.size)}</td>${m.pct.map((p, idx) => {
        if (p === null) return '<td style="color:var(--text-4)">—</td>';
        const alpha = (0.08 + Math.min(1, p / 100) * 0.55).toFixed(2);
        return `<td class="v9-ret-cell" style="background:rgba(16,185,129,${alpha})" title="${m.retained[idx]} / ${m.size} 人">${p}%</td>`;
      }).join("")}</tr>`).join("") || `<tr><td colspan="${offs.length + 2}" class="panel-meta-muted">暂无留存队列数据</td></tr>`;
      const lifeRows = (res.lifecycle || []).slice(-10).map((l) => `<tr><td>${esc(l.day)}</td><td class="r" style="color:var(--ok)">+${fmtNum(l.newUsers)}</td><td class="r">${fmtNum(l.retained)}</td><td class="r" style="color:var(--accent-ink)">+${fmtNum(l.resurrected)}</td><td class="r" style="color:var(--text-4)">-${fmtNum(l.dormant)}</td></tr>`).join("");
      root.innerHTML = `<div class="v9-stack">${kpis}<section class="panel"><div class="panel-head"><span class="panel-title">队列留存热力图（${v9.retUnit === "week" ? "按周 W0–W7" : "按日 D0–D30"}）</span><div class="seg-tabs" id="ret-unit-tabs"><button type="button" class="seg-btn${v9.retUnit === "day" ? " active" : ""}" data-runit="day">按日</button><button type="button" class="seg-btn${v9.retUnit === "week" ? " active" : ""}" data-runit="week">按周</button></div></div><div style="overflow-x:auto"><table class="v9-ret-table"><thead><tr><th>首访队列</th><th>基数</th>${offs.map((o) => `<th>${unitLbl}+${o}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></section><section class="panel"><div class="panel-head"><span class="panel-title">近 10 日用户生命周期四象限</span><span class="panel-meta-muted">新增 · 持续活跃 · 回流 · 休眠</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>日期</th><th class="r">新增 (New)</th><th class="r">持续活跃 (Retained)</th><th class="r">回流 (Resurrected)</th><th class="r">休眠 (Dormant)</th></tr></thead><tbody>${lifeRows}</tbody></table></div></section></div>`;
      bindTabs("ret-unit-tabs", "data-runit", (u) => { v9.retUnit = u; renderRetentionView(); });
    });
  }

  function renderCohortManagerView() {
    const root = $("cohorts-root"); if (!root) return;
    root.innerHTML = '<div class="pd-loading">正在加载动态人群与画像分析...</div>';
    apiGet(`/api/cohorts.json?id=${encodeURIComponent(v9.cohProj)}&evaluate=${encodeURIComponent(v9.activeCohort)}`).then((res) => {
      if (!res?.ok) { root.innerHTML = '<div class="pd-notice">人群引擎暂不可用。</div>'; return; }
      v9.cohorts = res.cohorts || [];
      const ev = res.evaluation || {};
      const cards = v9.cohorts.map((c) => `<button type="button" class="v9-coh-card${c.id === v9.activeCohort ? " active" : ""}" data-eval-coh="${esc(c.id)}"><div class="v9-coh-head"><span class="v9-coh-name">${esc(c.name)}</span><span class="v9-tag">${c.builtin ? "内置" : "自定义"}</span></div><div class="v9-coh-desc">${esc(c.description || c.id)}</div></button>`).join("");
      const cohOpts = (sel) => v9.cohorts.map((c) => `<option value="${esc(c.id)}"${c.id === sel ? " selected" : ""}>${esc(c.name)}</option>`).join("");
      const detail = ev.ok ? `<section class="panel"><div class="panel-head"><span class="panel-title">人群画像：${esc(ev.cohort?.name || v9.activeCohort)}（${fmtNum(ev.count)} 人）</span><span class="panel-meta-muted">实名占比 ${ev.identifiedPct || 0}% · 平均活跃 ${ev.avgActiveDays || 0} 天 · 平均事件 ${ev.avgEvents || 0}</span></div><div class="v9-grid-2"><div><div class="panel-meta-muted" style="margin-bottom:6px">终端 & 引流分布</div><div class="pd-pill-wrap">${(ev.devices || []).map((d) => `<span class="pd-stat-pill">${esc(d.key)} <strong>${fmtNum(d.count)}</strong></span>`).join("")}${(ev.referrers || []).slice(0, 5).map((r) => `<span class="pd-stat-pill">${esc(r.host)} <strong>${fmtNum(r.count)}</strong></span>`).join("")}</div></div><div><div class="panel-meta-muted" style="margin-bottom:6px">样本用户（点击查看时间轴）</div><div class="pd-pill-wrap">${(ev.samplePersons || []).slice(0, 8).map((p) => `<button type="button" class="mini-btn is-inspect" data-open-person="${esc(p.personId)}">${esc(p.externalUserId || p.personId.slice(0, 12))}</button>`).join("") || '<span class="panel-meta-muted">暂无样本</span>'}</div></div></div></section>` : "";
      const createBox = canOps ? `<section class="panel"><div class="panel-head"><span class="panel-title">新建自定义人群规则</span><span class="panel-meta-muted">参数化安全规则引擎</span></div><div class="v9-bar" style="margin-bottom:0"><input class="v9-input" id="nc-id" placeholder="人群 ID (如 high-intent)"><input class="v9-input" id="nc-name" placeholder="人群名称"><select class="select-ctl" id="nc-field"><option value="active_days">活跃天数 (active_days)</option><option value="total_events">事件总数 (total_events)</option><option value="projects_count">跨站项目数</option><option value="is_identified">是否实名 (0/1)</option><option value="device">终端 (desktop/mobile)</option><option value="first_referrer">首访引流域名</option><option value="country">国家代码 (CN/US)</option><option value="did_event">做过事件 (did_event)</option></select><select class="select-ctl" id="nc-cmp"><option value=">=">&gt;=</option><option value="==">==</option><option value="contains">包含</option></select><input class="v9-input" id="nc-val" placeholder="阈值或事件名 (如 3)"><button type="button" class="btn btn-primary" id="btn-save-coh">保存人群</button><span class="panel-meta-muted" id="nc-msg"></span></div></section>` : "";
      const cmpBox = `<section class="panel"><div class="panel-head"><span class="panel-title">人群横向对比（A vs B）</span><div class="top-actions"><select class="select-ctl" id="cmp-a">${cohOpts(v9.cmpA)}</select><span class="panel-meta-muted">vs</span><select class="select-ctl" id="cmp-b">${cohOpts(v9.cmpB)}</select><button type="button" class="btn" id="btn-run-cmp">开始对比</button></div></div><div id="cmp-result"><div class="panel-meta-muted">点击「开始对比」查看两组人群的活跃度、留存与高频转化差异。</div></div></section>`;
      root.innerHTML = `<div class="v9-stack"><section class="v9-coh-grid">${cards}</section>${detail}${cmpBox}${createBox}</div>`;
      root.onclick = (e) => {
        const ec = e.target.closest("[data-eval-coh]"); if (ec) { v9.activeCohort = ec.getAttribute("data-eval-coh"); renderCohortManagerView(); return; }
        const op = e.target.closest("[data-open-person]"); if (op) openPersonDrawer(op.getAttribute("data-open-person"));
      };
      if ($("btn-run-cmp")) $("btn-run-cmp").onclick = () => {
        v9.cmpA = $("cmp-a").value; v9.cmpB = $("cmp-b").value;
        apiPost("/api/cohorts/compare", { cohortA: v9.cmpA, cohortB: v9.cmpB, projectId: v9.cohProj, win: "d7" }).then((cr) => {
          if (!cr?.ok) return;
          $("cmp-result").innerHTML = `<table class="top-table"><thead><tr><th>指标</th><th class="r">${esc(cr.cohortA.cohort.name)}</th><th class="r">${esc(cr.cohortB.cohort.name)}</th><th class="r">差值 (A-B)</th></tr></thead><tbody><tr><td>人群规模</td><td class="r">${fmtNum(cr.cohortA.count)}</td><td class="r">${fmtNum(cr.cohortB.count)}</td><td class="r">${cr.diff.sizeDiff >= 0 ? "+" : ""}${cr.diff.sizeDiff}</td></tr><tr><td>平均活跃天数</td><td class="r">${cr.cohortA.avgActiveDays}</td><td class="r">${cr.cohortB.avgActiveDays}</td><td class="r">${cr.diff.avgActiveDaysDiff >= 0 ? "+" : ""}${cr.diff.avgActiveDaysDiff}</td></tr><tr><td>人均事件数</td><td class="r">${cr.cohortA.avgEvents}</td><td class="r">${cr.cohortB.avgEvents}</td><td class="r">${cr.diff.avgEventsDiff >= 0 ? "+" : ""}${cr.diff.avgEventsDiff}</td></tr><tr><td>实名占比</td><td class="r">${cr.cohortA.identifiedPct}%</td><td class="r">${cr.cohortB.identifiedPct}%</td><td class="r">—</td></tr></tbody></table>`;
        });
      };
      if ($("btn-save-coh")) $("btn-save-coh").onclick = () => {
        const field = $("nc-field").value, rawVal = $("nc-val").value.trim();
        const cond = field === "did_event" ? { field: "did_event", event: rawVal, window_days: 30, min_count: 1 } : { field, cmp: $("nc-cmp").value, value: isNaN(Number(rawVal)) ? rawVal : Number(rawVal) };
        apiPost("/api/cohorts", { id: $("nc-id").value, name: $("nc-name").value, projectId: v9.cohProj, rules: { op: "AND", conditions: [cond] } }).then((sr) => {
          if ($("nc-msg")) $("nc-msg").textContent = sr?.ok ? "✓ 已创建" : `✗ ${sr?.error || "参数错误"}`;
          if (sr?.ok) { v9.activeCohort = sr.id; renderCohortManagerView(); }
        });
      };
    });
  }

  function renderPersonsView() {
    const root = $("cohorts-root"); if (!root) return;
    root.innerHTML = '<div class="pd-loading">正在检索用户目录...</div>';
    const qs = new URLSearchParams({ id: v9.cohProj, kind: v9.perKind, q: v9.perQ, limit: "40" });
    apiGet("/api/persons.json?" + qs.toString()).then((res) => {
      if (!res?.ok) { root.innerHTML = '<div class="pd-notice">用户目录暂不可用。</div>'; return; }
      const rows = (res.persons || []).map((p) => `<tr data-open-person="${esc(p.personId)}" style="cursor:pointer"><td><span class="v9-tag ${p.isIdentified ? "is-id" : "is-anon"}">${p.isIdentified ? "实名" : (p.kind === "anon" ? "匿名" : "哈希")}</span> <strong style="font-family:var(--font-mono);font-size:12px">${esc(p.externalUserId || p.personId)}</strong></td><td>${esc((p.projects || []).join(", "))}</td><td>${esc(p.country || "-")} · ${esc(p.device)}</td><td class="r">${fmtNum(p.activeDays)} 天</td><td class="r">${fmtNum(p.totalEvents)}</td><td class="r" style="color:var(--text-4)">${esc(formatLocalTime(new Date(p.lastSeenTs * 1000).toISOString()).replace(" 本地", ""))}</td></tr>`).join("") || '<tr><td colspan="6" class="panel-meta-muted">暂无匹配用户</td></tr>';
      root.innerHTML = `<div class="v9-bar"><select class="select-ctl" id="per-kind-sel"><option value="all"${v9.perKind === "all" ? " selected" : ""}>全部身份 (${fmtNum(res.total)})</option><option value="identified"${v9.perKind === "identified" ? " selected" : ""}>仅已登录实名</option><option value="anon"${v9.perKind === "anon" ? " selected" : ""}>仅匿名长周期</option><option value="hash"${v9.perKind === "hash" ? " selected" : ""}>仅无存储哈希</option></select><input class="v9-input" id="per-q-inp" value="${esc(v9.perQ)}" placeholder="搜用户 ID / 国家 / 来源..."><button type="button" class="btn" id="per-go-btn">检索</button></div><section class="panel"><div class="panel-head"><span class="panel-title">用户画像目录（共 ${fmtNum(res.total)} 人 · 点击任意行查看完整时间轴）</span></div><div style="overflow-x:auto"><table class="top-table"><thead><tr><th>用户标识</th><th>跨站足迹</th><th>地区 / 设备</th><th class="r">活跃天数</th><th class="r">总事件</th><th class="r">最近活跃</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
      $("per-kind-sel").onchange = (e) => { v9.perKind = e.target.value; renderPersonsView(); };
      $("per-go-btn").onclick = () => { v9.perQ = $("per-q-inp").value.trim(); renderPersonsView(); };
      root.onclick = (e) => { const tr = e.target.closest("[data-open-person]"); if (tr) openPersonDrawer(tr.getAttribute("data-open-person")); };
    });
  }
  bindTabs("coh-sub-tabs", "data-cohsub", (v, b) => { v9.cohSub = v; $$("#coh-sub-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); loadCohortsView(); });

  function closePersonDrawer() {
    ["person-drawer", "person-backdrop"].forEach((id) => { const el = $(id); if (el) { el.classList.remove("is-open"); el.setAttribute("aria-hidden", "true"); } });
  }
  function openPersonDrawer(personId) {
    ["person-drawer", "person-backdrop"].forEach((id) => { const el = $(id); if (el) { el.classList.add("is-open"); el.setAttribute("aria-hidden", "false"); } });
    if ($("per-title")) $("per-title").textContent = personId;
    if ($("per-body")) $("per-body").innerHTML = '<div class="pd-loading">正在拉取用户画像与行为时间轴...</div>';
    apiGet(`/api/persons/${encodeURIComponent(personId)}`).then((res) => {
      if (!res?.ok) { $("per-body").innerHTML = `<div class="pd-notice">加载失败：${esc(res?.error || "not_found")}</div>`; return; }
      const p = res.person;
      $("per-badges").innerHTML = `<span class="v9-tag ${p.isIdentified ? "is-id" : "is-anon"}">${p.isIdentified ? "已登录实名" : p.kind}</span><span class="v9-tag">${esc(p.country || "XX")}</span><span class="v9-tag">${esc(p.device)}</span>`;
      $("per-title").textContent = p.externalUserId || p.personId;
      $("per-subtitle").textContent = `ID: ${p.personId} · 活跃 ${p.activeDays} 天 · 总事件 ${p.totalEvents} · 首访来源 ${p.firstReferrer || "(direct)"}`;
      const traits = Object.entries(p.traits || {}).map(([k, v]) => `<span class="pd-stat-pill">${esc(k)} <strong>${esc(String(v))}</strong></span>`).join("") || '<span class="panel-meta-muted">暂无自定义属性标签</span>';
      const projs = (p.projects || []).map((id) => `<span class="proto-pill">${esc(id)}</span>`).join(" ");
      const tl = (res.timeline || []).map((ev) => `<div class="v9-tl-item"><div class="v9-tl-head"><span><strong>${esc(ev.event)}</strong> · ${esc(ev.projectName)}</span><span class="panel-meta-muted">${esc(new Date(ev.ts * 1000).toISOString().slice(0, 19).replace("T", " "))} UTC</span></div><div style="font-family:var(--font-mono);font-size:11.5px;color:var(--text-2)">${esc(ev.path)}${ev.durationMs ? ` · 停留 ${fmtDurSec(ev.durationMs / 1000)}` : ""}${Object.keys(ev.props || {}).length ? ` · ${esc(JSON.stringify(ev.props))}` : ""}</div></div>`).join("") || '<div class="panel-meta-muted">暂无事件轨迹</div>';
      $("per-body").innerHTML = `<section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">跨站足迹与用户标签 (Traits)</span></div><div style="margin-bottom:8px">${projs}</div><div class="pd-pill-wrap">${traits}</div></section><section class="pd-section"><div class="pd-sec-head"><span class="pd-sec-title">行为事件时间轴（最新 ${res.timeline?.length || 0} 条）</span></div><div class="v9-timeline">${tl}</div></section>`;
    });
  }
  if ($("per-close")) $("per-close").onclick = closePersonDrawer;
  if ($("person-backdrop")) $("person-backdrop").onclick = closePersonDrawer;

  /* ── 4. AI Data Analyst & Weekly Intelligence Briefings (/ai) ── */
  function loadAiView() {
    apiGet("/api/insights.json?limit=15").then((res) => {
      v9.insights = res?.insights || [];
      renderAiView();
    });
  }

  function renderAiView() {
    const root = $("ai-root"); if (!root) return;
    const presets = [
      "诊断近 7 天全站流量与转化异动，给出 3 条可执行建议",
      "分析当前项目的用户留存（D1/D7）和黏性（DAU/MAU）健康度",
      "对比「已登录实名用户」与「移动端人群」的活跃与行为差异",
      "查一下最热门的自定义转化事件及各属性分布",
    ];
    const feed = v9.aiMsgs.map((m) => {
      const trace = m.toolTrace?.length ? `<details class="v9-trace"><summary>查看 AI 调用的 ${m.toolTrace.length} 条真实查询证据链 (${esc(m.model || "tool")})</summary><div class="v9-trace-list">${m.toolTrace.map((t) => `<div><strong>${esc(t.tool)}</strong>(${esc(JSON.stringify(t.args))}) → ${esc(t.preview)} (${t.ms}ms)</div>`).join("")}</div></details>` : "";
      return `<div class="v9-ai-msg ${m.role === "user" ? "is-user" : ""}">${m.role === "user" ? esc(m.content) : renderMdLite(m.content)}${trace}</div>`;
    }).join("") || '<div class="v9-ai-msg"><div class="panel-meta-muted">直接用自然语言提问，AI 分析师会自动调用 D1 漏斗 / 留存 / 路径 / 人群 / 异动工具链拉取真数并给出带证据链的结论。也可点击上方快捷问题一键开始。</div></div>';
    const insList = v9.insights.map((ins) => `<div class="v9-insight-item" data-view-ins="${ins.id}"><div style="display:flex;justify-content:space-between;gap:6px"><strong style="font-size:12.5px">${esc(ins.title)}</strong><span class="v9-tag">${esc(ins.kind)}</span></div><span class="panel-meta-muted">${esc(new Date(ins.createdAt * 1000).toISOString().slice(0, 16).replace("T", " "))} UTC</span></div>`).join("") || '<div class="panel-meta-muted">暂无历史简报，点击右上角「生成本周简报」立即生成第一份。</div>';

    root.innerHTML = `<div class="v9-grid-ai"><section class="panel"><div class="panel-head"><span class="panel-title">AI 问数工作台（零幻觉工具链）</span>${canOps ? '<label class="panel-meta-muted" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer"><input type="checkbox" id="ai-save-chk"> 保存本次结论</label>' : ""}</div><div class="v9-ai-prompts">${presets.map((q) => `<button type="button" class="chip" data-ai-preset="${esc(q)}">${esc(q)}</button>`).join("")}</div><div class="v9-ai-feed" id="ai-feed">${feed}</div><form class="v9-ai-composer" id="ai-form"><input id="ai-input" placeholder="输入数据分析问题，如：为什么最近移动端留存比桌面端低？" ${v9.aiBusy ? "disabled" : ""} autocomplete="off"><button type="submit" class="btn btn-primary" ${v9.aiBusy ? "disabled" : ""}>${v9.aiBusy ? "分析中..." : "发送"}</button></form></section><section class="panel"><div class="panel-head"><span class="panel-title">周报与分析归档 (${v9.insights.length})</span></div><div class="v9-stack" style="gap:8px" id="ai-ins-list">${insList}</div></section></div>`;

    const submitQ = (q) => {
      if (!q || v9.aiBusy) return;
      const save = Boolean($("ai-save-chk")?.checked);
      v9.aiBusy = true;
      const history = v9.aiMsgs.slice(-6).map((m) => ({ role: m.role, content: m.content }));
      v9.aiMsgs.push({ role: "user", content: q });
      renderAiView();
      apiPost("/api/ai/analyze", { question: q, projectId: v9.aiProj, win: v9.aiWin, messages: history, save }).then((res) => {
        v9.aiBusy = false;
        if (res?.ok) {
          v9.aiMsgs.push({ role: "assistant", content: res.answerMd, toolTrace: res.toolTrace || [], model: res.model || "" });
          if (res.savedId) loadAiView(); else renderAiView();
        } else {
          v9.aiMsgs.push({ role: "assistant", content: `分析请求失败：${res?.error || "unavailable"}`, toolTrace: res?.toolTrace || [] });
          renderAiView();
        }
      }).catch(() => { v9.aiBusy = false; v9.aiMsgs.push({ role: "assistant", content: "网络异常，无法连接 AI 分析接口。" }); renderAiView(); });
    };
    $("ai-form").onsubmit = (e) => { e.preventDefault(); submitQ($("ai-input").value.trim()); };
    root.onclick = (e) => {
      const pr = e.target.closest("[data-ai-preset]"); if (pr) return submitQ(pr.getAttribute("data-ai-preset"));
      const vi = e.target.closest("[data-view-ins]");
      if (vi) {
        const hit = v9.insights.find((x) => x.id === +vi.getAttribute("data-view-ins"));
        if (hit) { v9.aiMsgs.push({ role: "assistant", content: hit.summaryMd, toolTrace: hit.evidence?.toolTrace || [], model: hit.kind }); renderAiView(); }
      }
    };
  }
  bindTabs("ai-win-tabs", "data-aiwin", (v, b) => { v9.aiWin = v; $$("#ai-win-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b)); });
  if ($("btn-ai-briefing")) $("btn-ai-briefing").onclick = function () {
    this.disabled = true; this.textContent = "生成中...";
    apiPost("/api/ai/briefing", { projectId: v9.aiProj, win: v9.aiWin, dispatch: false }).then((res) => {
      if (res?.ok) { v9.aiMsgs.push({ role: "assistant", content: res.summaryMd, model: "weekly_briefing" }); loadAiView(); }
    }).finally(() => { this.disabled = false; this.textContent = "生成本周简报"; });
  };

  /* ── Bridge Hooks ── */
  window.__Z_V9 = {
    onCatalogReady: () => { populateProjectSelects(); },
    scopeProject: (sec, pid) => {
      if (!pid) return;
      if (sec === "funnels") v9.funProj = pid;
      else if (sec === "cohorts") v9.cohProj = pid;
      else if (sec === "ai") v9.aiProj = pid;
    },
    onNavigate: (sec) => {
      populateProjectSelects();
      if (sec === "telemetry") syncTelSub();
      else if (sec === "funnels") loadFunnelsView();
      else if (sec === "cohorts") loadCohortsView();
      else if (sec === "ai") loadAiView();
    },
  };
  populateProjectSelects();
  if (["telemetry", "funnels", "cohorts", "ai"].includes(state.section)) window.__Z_V9.onNavigate(state.section);
})();

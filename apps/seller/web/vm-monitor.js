// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // vm-monitor.ts
  (() => {
    function el(id) {
      return document.getElementById(id);
    }
    const dialog = el("vm-monitor");
    const opener = el("monitor-open");
    const closeBtn = el("monitor-close");
    const ranges = el("monitor-ranges");
    if (!dialog || !opener) return;
    let visible = false;
    let period = 300;
    let revision = 0;
    let timer;
    let data;
    const clock = (time) => new Date(time * 1e3).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
    function size(value) {
      const units = ["B", "KiB", "MiB", "GiB", "TiB"];
      let i = 0;
      while (value >= 1024 && i < units.length - 1) {
        value /= 1024;
        i++;
      }
      return Number(value.toFixed(i >= 3 ? 2 : i === 1 ? 1 : 0)) + " " + units[i];
    }
    const rate = (n) => size(n) + "/s";
    function chart(id, fields, value, detail, fixedMax) {
      if (!data) return;
      const card = el("chart-" + id);
      if (!card) return;
      const strong = card.querySelector("strong");
      if (strong) strong.textContent = value;
      const detailEl = card.querySelector(".chart-detail");
      if (detailEl) detailEl.textContent = detail;
      const canvas = card.querySelector("canvas");
      if (!canvas) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const scale = devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(scale, scale);
      const style = getComputedStyle(card);
      const color = (token) => style.getPropertyValue(token).trim();
      const left = data.now - period;
      const points = data.points;
      const peak = Math.max(1, ...points.flatMap((p) => fields.map((f) => p[f])));
      const max = id === "cpu" ? [5, 10, 25, 50, 100].find((v) => v >= Math.min(100, peak)) ?? 100 : fixedMax || 2 ** Math.ceil(Math.log2(peak));
      const tickLabel = (n) => id === "cpu" ? n + "%" : id === "mem" ? size(n) : rate(n);
      ctx.font = "11px system-ui";
      const ticksY = [max, max / 2, 0];
      const gutter = Math.ceil(Math.max(...ticksY.map((n) => ctx.measureText(tickLabel(n)).width))) + 9;
      const top = 9;
      const bottom = height - 8;
      ctx.textBaseline = "middle";
      for (const n of ticksY) {
        const y = bottom - n / max * (bottom - top);
        ctx.fillStyle = color("--muted");
        ctx.fillText(tickLabel(n), 0, y);
        ctx.strokeStyle = color("--border");
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(gutter, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      const axis = card.querySelector(".chart-axis");
      if (axis) axis.style.paddingLeft = gutter + "px";
      fields.forEach((field, i) => {
        ctx.strokeStyle = ctx.fillStyle = color(i ? "--chart-warm" : "--chart-cool");
        ctx.setLineDash(i ? [4, 2] : []);
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        let previous;
        for (const point of points) {
          const x = gutter + (point.stamp - left) / period * (width - gutter - 2);
          const y = bottom - (bottom - top) * Math.min(1, point[field] / max);
          if (!previous || point.segment !== previous.segment) {
            ctx.moveTo(x, y);
            ctx.fillRect(x - 1, y - 1, 2, 2);
          } else {
            ctx.lineTo(x, y);
          }
          previous = point;
        }
        ctx.stroke();
      });
      const ticks = card.querySelectorAll(".chart-axis small");
      if (ticks[0]) ticks[0].textContent = (period === 86400 ? "昨天 " : "") + clock(left);
      if (ticks[1]) ticks[1].textContent = clock(data.now);
    }
    function render() {
      if (!dialog || !dialog.open || !data) return;
      const s = data.latest ?? null;
      const liveSample = s && data.now - s.stamp < 20 ? s : null;
      const monitorTime = el("monitor-time");
      if (monitorTime) monitorTime.textContent = s ? "最近采样 " + clock(s.stamp) : "";
      const monitorMessage = el("monitor-message");
      if (monitorMessage) {
        monitorMessage.textContent = !s ? "等待工作区首次采样…" : !liveSample ? "采样已中断，图中显示最近记录。" : "";
      }
      chart("cpu", ["cpu"], liveSample ? liveSample.cpu.toFixed(1) + "%" : "—", "工作区全部核心", 100);
      chart("mem", ["mem"], liveSample ? size(liveSample.mem) : "—", s ? "共 " + size(s.ram) : "", s?.ram || 1);
      chart(
        "net",
        ["rx", "tx"],
        liveSample ? "↓ " + rate(liveSample.rx) + "　↑ " + rate(liveSample.tx) : "—",
        "接收（实线） · 发送（虚线）"
      );
      chart(
        "disk",
        ["rd", "wr"],
        liveSample ? "读 " + rate(liveSample.rd) + "　写 " + rate(liveSample.wr) : "—",
        s ? "可用 " + size(s.free) + " / " + size(s.total) + " · 写入为虚线" : ""
      );
    }
    function refresh() {
      clearTimeout(timer);
      const request = ++revision;
      if (!visible || !dialog) return;
      const tauri = window.__TAURI__;
      if (!tauri) return;
      const seconds = dialog.open ? period : 0;
      tauri.core.invoke("vm_usage", { seconds }).then((result) => {
        if (request !== revision) return;
        data = result;
        const latest = result.latest ?? null;
        const live = latest && result.now - latest.stamp < 20;
        const vmFree = el("vm-free");
        if (vmFree) vmFree.textContent = live ? "磁盘可用 " + size(latest.free) : "";
        render();
      }).catch(() => {
        if (request !== revision) return;
        const vmFree = el("vm-free");
        if (vmFree) vmFree.textContent = "";
        const monitorMessage = el("monitor-message");
        if (monitorMessage) monitorMessage.textContent = "暂时无法读取工作区用量，正在重试。";
      }).finally(() => {
        if (request === revision) timer = setTimeout(refresh, 5e3);
      });
    }
    opener.onclick = () => {
      dialog.showModal();
      refresh();
    };
    if (closeBtn) closeBtn.onclick = () => dialog.close();
    dialog.addEventListener("close", refresh);
    if (ranges) {
      ranges.onchange = (e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
          period = Number(e.target.value);
        }
        if (data) {
          data = { ...data, points: [] };
          render();
        }
        refresh();
      };
    }
    new ResizeObserver(render).observe(dialog);
    const api = {
      setVisible(next) {
        if (visible === next) return;
        visible = next;
        opener.hidden = !next;
        if (!next) {
          if (dialog.open) dialog.close();
          data = void 0;
          const vmFree = el("vm-free");
          if (vmFree) vmFree.textContent = "";
        }
        refresh();
      }
    };
    window.vmMonitor = api;
  })();
})();

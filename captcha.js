/* 记忆管家 · 自研人机校验组件（滑动拼图 / 九宫格拼图）
 * 用法：var ans = await JygjCaptcha.solve();   ans = {captcha, captcha_x, captcha_order} 或 null(取消)
 *       需要强制九宫格时：await JygjCaptcha.solve({force:"jigsaw"})
 * 服务端：云中转 action=captcha_new 下发挑战，答案封在 token 里；提交时带 captcha/captcha_x/captcha_order
 */
(function () {
  var API = "https://iiybspwrelzhitqhqnzz.supabase.co/functions/v1/ai-proxy";

  var css = "" +
    ".jgc-mask{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:18px}" +
    ".jgc-panel{width:100%;max-width:360px;background:#141821;border:1px solid #2a3140;border-radius:16px;padding:16px;box-shadow:0 18px 50px rgba(0,0,0,.5);color:#e8ecf3;font-family:inherit}" +
    ".jgc-title{font-size:15px;font-weight:600;margin-bottom:4px}" +
    ".jgc-sub{font-size:12px;color:#8d98ab;margin-bottom:12px;line-height:1.6}" +
    ".jgc-board{position:relative;border-radius:10px;overflow:hidden;background:#0b0f16;user-select:none;touch-action:none}" +
    ".jgc-board img{display:block;width:100%;height:auto;pointer-events:none;-webkit-user-drag:none;user-select:none}" +
    ".jgc-piece{position:absolute;left:0;top:0;width:48px;height:48px;border-radius:4px;box-shadow:0 3px 10px rgba(0,0,0,.75);cursor:grab;touch-action:none;-webkit-user-drag:none;user-select:none;z-index:3}" +
    ".jgc-grid{position:relative;margin:0 auto}" +
    ".jgc-slot{position:absolute;box-sizing:border-box;border:1px dashed rgba(255,255,255,.35);border-radius:4px;display:flex;align-items:center;justify-content:center}" +
    ".jgc-slot img{width:100%;height:100%;border-radius:3px}" +
    ".jgc-track{position:relative;margin-top:12px;height:44px;border-radius:10px;background:#111722;border:1px solid #2a3140;overflow:hidden;user-select:none;touch-action:none}" +
    ".jgc-fill{position:absolute;left:0;top:0;bottom:0;width:0;background:rgba(47,107,255,.28)}" +
    ".jgc-handle{position:absolute;top:2px;left:2px;height:38px;width:104px;border-radius:8px;background:#2f6bff;color:#fff;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none;-webkit-user-drag:none;box-shadow:0 2px 10px rgba(0,0,0,.45);z-index:2}" +
    ".jgc-hint{font-size:12px;color:#8d98ab;margin-top:8px;text-align:center}" +
    ".jgc-tray{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;justify-content:center}" +
    ".jgc-tile{width:52px;height:52px;border-radius:6px;overflow:hidden;border:2px solid transparent;cursor:pointer;position:relative}" +
    ".jgc-tile img{width:100%;height:100%;display:block;pointer-events:none;-webkit-user-drag:none}" +
    ".jgc-tile.sel{border-color:#4c8dff;box-shadow:0 0 0 3px rgba(76,141,255,.25)}" +
    ".jgc-tile.done{opacity:.25;pointer-events:none}" +
    ".jgc-actions{display:flex;gap:10px;margin-top:14px}" +
    ".jgc-btn{flex:1;padding:11px;border-radius:10px;border:1px solid #2a3140;background:#1b2130;color:#cfd8e8;font-size:14px;cursor:pointer}" +
    ".jgc-btn.main{background:#2f6bff;border-color:#2f6bff;color:#fff}" +
    ".jgc-btn:disabled{opacity:.45;cursor:not-allowed}" +
    ".jgc-msg{font-size:12px;color:#ff8a8a;min-height:16px;margin-top:8px}";

  var styleEl = document.createElement("style");
  styleEl.textContent = css;
  document.head.appendChild(styleEl);

  function post(payload) {
    return fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); });
  }

  function solve(opts) {
    var forceKind = (opts && opts.force) || "";
    return new Promise(function (resolve) {
      var mask = document.createElement("div");
      mask.className = "jgc-mask";
      var panel = document.createElement("div");
      panel.className = "jgc-panel";
      mask.appendChild(panel);
      document.body.appendChild(mask);

      function close(ans) {
        mask.remove();
        resolve(ans || null);
      }

      function fill(chal) {
        panel.innerHTML = "";
        var answer = { captcha: chal.token, captcha_x: null, captcha_order: "" };
        var title = document.createElement("div");
        title.className = "jgc-title";
        var sub = document.createElement("div");
        sub.className = "jgc-sub";
        var board = document.createElement("div");
        board.className = "jgc-board";
        var msg = document.createElement("div");
        msg.className = "jgc-msg";
        var actions = document.createElement("div");
        actions.className = "jgc-actions";
        var cancel = document.createElement("button");
        cancel.className = "jgc-btn";
        cancel.textContent = "取消";
        var okBtn = document.createElement("button");
        okBtn.className = "jgc-btn main";
        okBtn.textContent = "完成校验";
        actions.appendChild(cancel);
        actions.appendChild(okBtn);
        panel.appendChild(title);
        panel.appendChild(sub);
        panel.appendChild(board);
        panel.appendChild(msg);
        panel.appendChild(actions);

        cancel.onclick = function () { close(null); };
        okBtn.onclick = function () { close(answer); };

        if (chal.kind === "jigsaw") {
          buildJigsaw(chal, board, panel, msg, answer, okBtn);
        } else {
          buildSlider(chal, board, msg, answer, okBtn);
        }
      }

      function buildSlider(chal, board, msg, answer, okBtn) {
        var titleEl = panel.querySelector(".jgc-title");
        var subEl = panel.querySelector(".jgc-sub");
        titleEl.textContent = "拖动下面的滑块，把拼块对齐缺口";
        subEl.textContent = "手指按住底部的滑块条，向右拖，上面的小方块会跟着走；对准缺口后松手，再点「完成校验」。";

        var bg = document.createElement("img");
        bg.src = chal.bg;
        bg.draggable = false;
        board.appendChild(bg);

        var piece = document.createElement("img");
        piece.className = "jgc-piece";
        piece.src = chal.piece;
        piece.draggable = false;
        board.appendChild(piece);

        var track = document.createElement("div");
        track.className = "jgc-track";
        var fill = document.createElement("div");
        fill.className = "jgc-fill";
        var handle = document.createElement("div");
        handle.className = "jgc-handle";
        handle.textContent = "拖动滑块";
        track.appendChild(fill);
        track.appendChild(handle);
        panel.insertBefore(track, msg);

        var hint = document.createElement("div");
        hint.className = "jgc-hint";
        hint.textContent = "按住滑块往右拖";
        panel.insertBefore(hint, msg);

        var scale = 0, ratio = 0;

        function layout() {
          var cw = board.clientWidth;
          if (!cw) return;
          scale = cw / chal.bw;
          piece.style.width = (chal.pw * scale) + "px";
          piece.style.height = (chal.ph * scale) + "px";
          piece.style.top = (chal.py * scale) + "px";
          apply();
        }

        function apply() {
          var cw = board.clientWidth || 0;
          var tw = track.clientWidth || 0;
          if (!cw || !tw) return;
          var pieceMax = Math.max(0, cw - chal.pw * scale);
          var handleMax = Math.max(0, tw - handle.offsetWidth - 4);
          var px = ratio * pieceMax;
          piece.style.left = px + "px";
          handle.style.left = (2 + ratio * handleMax) + "px";
          fill.style.width = (2 + ratio * handleMax + handle.offsetWidth / 2) + "px";
          answer.captcha_x = Math.round(px / (scale || 1));
        }

        var dragging = false, startX = 0, startRatio = 0;

        handle.addEventListener("pointerdown", function (e) {
          e.preventDefault();
          dragging = true;
          startX = e.clientX;
          startRatio = ratio;
          try { handle.setPointerCapture(e.pointerId); } catch (err) { }
          handle.style.cursor = "grabbing";
        });
        handle.addEventListener("pointermove", function (e) {
          if (!dragging) return;
          e.preventDefault();
          var tw = track.clientWidth || 1;
          var handleMax = Math.max(1, tw - handle.offsetWidth - 4);
          ratio = Math.max(0, Math.min(1, startRatio + (e.clientX - startX) / handleMax));
          apply();
          hint.textContent = ratio >= 1 ? "拖到头了，没对准就往回挪一点" : "按住滑块往右拖";
        });
        handle.addEventListener("pointerup", function () {
          dragging = false;
          handle.style.cursor = "grab";
        });
        handle.addEventListener("pointercancel", function () { dragging = false; });

        if (bg.complete && bg.naturalWidth) layout();
        bg.addEventListener("load", layout);
        window.addEventListener("resize", layout);
        setTimeout(layout, 60);
      }

      function buildJigsaw(chal, board, panel, msg, answer, okBtn) {
        var titleEl = panel.querySelector(".jgc-title");
        var subEl = panel.querySelector(".jgc-sub");
        titleEl.textContent = "把 9 块拼回原位";
        subEl.textContent = "下面淡色底图是整张图的原样：先点一块碎片，再点它对应的格子。全部放好点「完成校验」。";

        board.style.width = chal.bw + "px";
        board.style.maxWidth = "100%";
        board.style.aspectRatio = String(chal.bw / chal.bh);
        var boardImg = document.createElement("img");
        boardImg.src = chal.board;
        board.appendChild(boardImg);

        var sizePct = 100 / chal.n;
        var slots = [];
        for (var i = 0; i < chal.n * chal.n; i++) {
          var slot = document.createElement("div");
          slot.className = "jgc-slot";
          slot.style.width = sizePct + "%";
          slot.style.height = sizePct + "%";
          slot.style.left = ((i % chal.n) * sizePct) + "%";
          slot.style.top = (Math.floor(i / chal.n) * sizePct) + "%";
          board.appendChild(slot);
          slots.push(slot);
        }

        var tray = document.createElement("div");
        tray.className = "jgc-tray";
        panel.insertBefore(tray, msg);

        var placed = new Array(chal.n * chal.n).fill(-1);
        var tiles = [];
        var selected = -1;

        function refresh() {
          var all = true;
          for (var i = 0; i < placed.length; i++) if (placed[i] < 0) all = false;
          okBtn.disabled = !all;
          answer.captcha_order = placed.join(",");
          answer.captcha_x = null;
        }

        slots.forEach(function (slot, idx) {
          slot.addEventListener("click", function () {
            if (selected < 0) return;
            var old = placed.indexOf(selected);
            if (old >= 0) slots[old].innerHTML = "";
            placed[old] = -1;
            placed[idx] = selected;
            slot.innerHTML = "";
            var img = document.createElement("img");
            img.src = chal.tiles[selected];
            slot.appendChild(img);
            tiles[selected].classList.add("done");
            tiles[selected].classList.remove("sel");
            selected = -1;
            msg.textContent = "";
            refresh();
          });
        });

        chal.tiles.forEach(function (src, k) {
          var t = document.createElement("div");
          t.className = "jgc-tile";
          var img = document.createElement("img");
          img.src = src;
          t.appendChild(img);
          t.addEventListener("click", function () {
            if (t.classList.contains("done")) return;
            tiles.forEach(function (x) { x.classList.remove("sel"); });
            selected = k;
            t.classList.add("sel");
            msg.textContent = "";
          });
          tray.appendChild(t);
          tiles.push(t);
        });

        okBtn.disabled = true;
        refresh();
      }

      fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "captcha_new", force: forceKind })
      }).then(function (r) { return r.json(); }).then(function (chal) {
        if (!chal || !chal.ok) throw new Error("challenge failed");
        if (!chal.token) {
          panel.innerHTML = '<div class="jgc-title">校验没发下来</div><div class="jgc-sub">服务器忙，关掉重试一次。</div>';
          return;
        }
        fill(chal);
      }).catch(function () {
        panel.innerHTML = '<div class="jgc-title">校验没发下来</div><div class="jgc-sub">网络或服务器问题，关掉重试一次。</div>';
      });
    });
  }

  window.JygjCaptcha = { solve: solve };
})();

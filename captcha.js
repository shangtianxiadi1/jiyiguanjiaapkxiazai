/* 记忆管家 · 自研人机校验组件（滑动拼图 / 九宫格拼图）
 * 用法：var ans = await JygjCaptcha.solve();   ans = {captcha, captcha_x, captcha_order} 或 null(取消)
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

  function solve() {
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
        titleEl.textContent = "拖动拼块到缺口";
        subEl.textContent = "手指按住小方块，沿图左右拖动，对准缺口后松手，再点「完成校验」。整张图也能按，按下就跟着走。";

        var bg = document.createElement("img");
        bg.src = chal.bg;
        bg.draggable = false;
        board.appendChild(bg);

        var piece = document.createElement("img");
        piece.className = "jgc-piece";
        piece.src = chal.piece;
        piece.draggable = false;
        board.appendChild(piece);

        var scale = 0, posX = 0, dragging = false, grabDX = 0;

        function layout() {
          var cw = board.clientWidth || board.parentNode.clientWidth;
          if (!cw) return;
          scale = cw / chal.bw;
          piece.style.width = (chal.pw * scale) + "px";
          piece.style.height = (chal.ph * scale) + "px";
          piece.style.top = (chal.py * scale) + "px";
          piece.style.left = posX + "px";
        }

        function setX(clientX) {
          if (!scale) layout();
          if (!scale) return;
          var rect = board.getBoundingClientRect();
          var max = board.clientWidth - chal.pw * scale;
          var nx = clientX - rect.left - grabDX;
          posX = Math.max(0, Math.min(max, nx));
          piece.style.left = posX + "px";
          answer.captcha_x = Math.round(posX / scale);
        }

        function onDown(e) {
          e.preventDefault();
          dragging = true;
          var rect = board.getBoundingClientRect();
          var pl = parseFloat(piece.style.left) || 0;
          var px = e.clientX - rect.left;
          // 按在方块上就保持相对位置，按在别处就直接跳过去跟着拖
          grabDX = (px >= pl && px <= pl + chal.pw * scale) ? px - pl : chal.pw * scale / 2;
          setX(e.clientX);
          try { board.setPointerCapture(e.pointerId); } catch (err) { }
          piece.style.cursor = "grabbing";
        }

        function onMove(e) {
          if (!dragging) return;
          e.preventDefault();
          setX(e.clientX);
        }

        function onUp() {
          dragging = false;
          piece.style.cursor = "grab";
        }

        board.addEventListener("pointerdown", onDown);
        board.addEventListener("pointermove", onMove);
        board.addEventListener("pointerup", onUp);
        board.addEventListener("pointercancel", onUp);
        board.addEventListener("touchstart", function (e) { e.preventDefault(); }, { passive: false });
        board.addEventListener("touchmove", function (e) { e.preventDefault(); }, { passive: false });

        function ready() { layout(); answer.captcha_x = Math.round(posX / scale); }
        if (bg.complete && bg.naturalWidth) ready();
        bg.addEventListener("load", ready);
        window.addEventListener("resize", function () { layout(); });
        setTimeout(function () { layout(); answer.captcha_x = Math.round(posX / (scale || 1)); }, 60);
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
        body: JSON.stringify({ action: "captcha_new" })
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

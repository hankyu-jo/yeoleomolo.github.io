// 편지·영상 / 공연 의견 공통 스크립트 (테스트 환경)
// 사용: Community.init({ el: "#community", configUrl: "../../data/letters.json", kind: "letters" | "ideas" })
(function () {
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  // HTML 이스케이프 후 http(s) URL만 링크로 (board.js와 같은 규칙)
  function linkify(text) {
    return esc(text).replace(/https?:\/\/[^\s<]+/g, function (u) {
      var tail = (u.match(/[.,)!?;:]+$/) || [""])[0];
      var clean = tail ? u.slice(0, u.length - tail.length) : u;
      return '<a href="' + clean + '" target="_blank" rel="noopener noreferrer">' + clean + "</a>" + tail;
    });
  }
  var pad = function (n) { return (n < 10 ? "0" : "") + n; };
  function fmtDate(ms) {
    if (ms == null) return "";
    var d = new Date(ms);
    return d.getFullYear() + "." + pad(d.getMonth() + 1) + "." + pad(d.getDate());
  }
  // 시트 날짜 문자열 → epoch(ms). ISO·한국식(오전/오후)·슬래시 형식을 모두 받는다. 못 읽으면 null.
  function parseWhen(v) {
    var s = String(v == null ? "" : v).trim();
    if (!s) return null;
    var t = Date.parse(s);
    if (!isNaN(t)) return t;
    var m = s.match(/(\d{4})[.\-\/]\s*(\d{1,2})[.\-\/]\s*(\d{1,2})\.?(?:\s*(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/i);
    if (m) {
      var h = m[5] ? Number(m[5]) : 0, ap = (m[4] || "").toLowerCase();
      if (/오후|pm/.test(ap) && h < 12) h += 12;
      if (/오전|am/.test(ap) && h === 12) h = 0;
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, m[6] ? Number(m[6]) : 0, m[7] ? Number(m[7]) : 0).getTime();
    }
    return null;
  }

  // ---- 구글 드라이브 영상 링크 ----
  function firstUrl(s) {
    var m = String(s == null ? "" : s).match(/https?:\/\/[^\s,"<>]+/);
    return m ? m[0] : "";
  }
  function safeHttp(u) {
    var s = String(u == null ? "" : u).trim();
    return /^https?:\/\//i.test(s) ? s : "";
  }
  // https://drive.google.com/file/d/{ID}/view, open?id={ID}, uc?id={ID}, docs.google.com/... 에서 ID만 뽑는다.
  function driveId(url) {
    var s = firstUrl(url);
    if (!s) return "";
    var r = s.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/);
    if (r) return r[1];
    r = s.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*?&)?id=([A-Za-z0-9_-]+)/);
    if (r) return r[1];
    r = s.match(/drive\.google\.com\/thumbnail\?id=([A-Za-z0-9_-]+)/);
    if (r) return r[1];
    r = s.match(/docs\.google\.com\/(?:file\/d\/|uc\?(?:[^#]*?&)?id=)([A-Za-z0-9_-]+)/);
    if (r) return r[1];
    return "";
  }

  // ---- CSV ----
  // 구글 시트 "웹에 게시 → CSV" 응답을 읽는다. 따옴표·줄바꿈이 든 셀도 처리.
  function parseCsv(text) {
    text = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    var rows = [], row = [], cur = "", q = false, i, c;
    for (i = 0; i < text.length; i++) {
      c = text.charAt(i);
      if (q) {
        if (c === '"') {
          if (text.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false;
        } else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cur); cur = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text.charAt(i + 1) === "\n") i++;
        row.push(cur); cur = "";
        if (!(row.length === 1 && row[0] === "")) rows.push(row);
        row = [];
      } else cur += c;
    }
    if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  function norm(s) {
    return String(s == null ? "" : s).replace(/^\uFEFF/, "").replace(/\s+/g, "").replace(/[·ㆍ•\/]/g, "").toLowerCase();
  }
  var DATE_COLS = ["타임스탬프", "제출시각", "timestamp", "일시", "날짜", "응답일시"];
  var NAME_COLS = ["이름", "필명", "이름또는필명", "성함", "닉네임", "name"];
  var TITLE_COLS = ["제목", "한줄제목"];
  var FIELDS = {
    letters: {
      date: DATE_COLS,
      name: NAME_COLS,
      type: ["구분", "종류", "유형", "형태"],
      title: TITLE_COLS,
      body: ["편지내용", "편지", "내용", "본문", "소개", "한마디"],
      video: ["영상파일", "영상링크", "영상", "동영상", "파일업로드", "동영상파일", "영상url", "영상주소", "드라이브링크"]
    },
    ideas: {
      date: DATE_COLS,
      name: NAME_COLS,
      category: ["분야", "영역", "주제", "카테고리", "의견분야", "구분"],
      title: TITLE_COLS,
      body: ["의견내용", "의견", "내용", "본문", "한마디"]
    }
  };
  // 헤더 이름을 필드별 열 번호로. 정확히 같은 이름 → 부분 일치 순. 한 열을 두 번 쓰지 않는다.
  function mapColumns(kind, header) {
    var fields = FIELDS[kind], used = [], idx = {}, k, names, j, i, found;
    var keys = Object.keys(fields);
    for (var p = 0; p < 2; p++) {
      for (var ki = 0; ki < keys.length; ki++) {
        k = keys[ki];
        if (idx[k] != null) continue;
        names = fields[k];
        found = -1;
        for (i = 0; i < header.length && found < 0; i++) {
          if (used.indexOf(i) >= 0) continue;
          var h = norm(header[i]);
          if (!h) continue;
          for (j = 0; j < names.length; j++) {
            var a = norm(names[j]);
            if (p === 0 ? h === a : h.indexOf(a) >= 0) { found = i; break; }
          }
        }
        if (found >= 0) { idx[k] = found; used.push(found); }
      }
    }
    return idx;
  }
  // rows(헤더 포함) → 항목 배열. 페이지가 아는 열이 하나도 없으면 null(형식 오류).
  function rowsToItems(kind, rows) {
    if (!rows || !rows.length) return null;
    var idx = mapColumns(kind, rows[0]);
    if (idx.date == null && idx.name == null && idx.title == null && idx.body == null) return null;
    var items = [], r, it, row;
    for (r = 1; r < rows.length; r++) {
      row = rows[r];
      var get = function (k) { return idx[k] == null ? "" : String(row[idx[k]] == null ? "" : row[idx[k]]).trim(); };
      var name = get("name"), title = get("title"), body = get("body");
      var video = kind === "letters" ? get("video") : "";
      var catText = kind === "ideas" ? get("category") : "";
      if (!name && !title && !body && !video && !catText) continue;
      var when = parseWhen(get("date"));
      it = { name: name, title: title, body: body, when: when, dateText: fmtDate(when) || get("date"), sample: false };
      if (kind === "letters") {
        var ty = get("type");
        it.videoUrl = video;
        it.type = /영상|동영상|video/i.test(ty) ? "video" : (/편지|letter/i.test(ty) ? "letter" : (video ? "video" : "letter"));
      } else {
        it.cat = categoryOf(catText);
      }
      items.push(it);
    }
    return sortItems(items);
  }

  // ---- 분류 ----
  function categoryOf(s) {
    var t = norm(s);
    if (/무대|연출|동선|무빙/.test(t)) return "stage";
    if (/곡|레퍼토리|선곡|프로그램|악곡/.test(t)) return "song";
    return "etc";
  }
  var CAT_LABEL = { stage: "무대·연출", song: "곡·레퍼토리", etc: "홍보·기타" };

  function sortItems(list) {
    list.forEach(function (x, i) { x._i = i; });
    return list.sort(function (a, b) {
      var aw = a.when || 0, bw = b.when || 0;
      if (aw !== bw) return bw - aw; // 최신순
      return a._i - b._i;
    });
  }

  function init(opt) {
    var root = document.querySelector(opt.el);
    if (!root) return;
    var kind = opt.kind === "ideas" ? "ideas" : "letters";
    var cfg = null, items = [], filter = "", mode = "sample", loadNotice = "";

    var CHIPS = kind === "letters"
      ? [["", "전체"], ["letter", "편지"], ["video", "영상"]]
      : [["", "전체"], ["stage", "무대·연출"], ["song", "곡·레퍼토리"], ["etc", "홍보·기타"]];

    function sampleItem(s, i) {
      var when = parseWhen(s.date);
      var it = {
        name: s.name || "", title: s.title || "", body: s.body || "",
        when: when, dateText: fmtDate(when) || String(s.date || ""), sample: true, _i: i
      };
      if (kind === "letters") {
        it.videoUrl = s.videoUrl || "";
        it.type = s.type === "video" ? "video" : "letter";
      } else {
        it.cat = categoryOf(s.category || "");
      }
      return it;
    }
    function groupOf(it) { return kind === "letters" ? it.type : it.cat; }
    function matches(it) { return !filter || groupOf(it) === filter; }
    function countOf(v) {
      if (!v) return items.length;
      return items.filter(function (x) { return groupOf(x) === v; }).length;
    }

    // ---- 편지·영상 무로그인 업로드 폼 (Apps Script 웹앱) ----
    // 필터를 눌러 다시 그려도 입력하던 내용이 남도록 초안을 여기에 둔다.
    var upload = { open: false, name: "", kind: "letter", title: "", body: "", file: null, msg: "", msgKind: "", msgUrl: "", busy: false };
    var KIND_HINT = {
      letter: "편지는 글로 남겨 주세요. 영상은 아래에 파일을 올려 주세요.",
      video: "영상은 아래에 파일을 올려 주세요. 큰 영상은 텔레그램 DM으로 직접 보내 주세요."
    };
    function maxFileMb() {
      var n = Number(cfg && cfg.maxFileMb);
      return n > 0 ? n : 35;
    }
    function uploadReady() { return !!safeHttp(cfg && cfg.uploadEndpoint); }
    function fmtMb(bytes) {
      var mb = bytes / (1024 * 1024);
      return (mb >= 1 ? mb.toFixed(1) : mb.toFixed(2)) + "MB";
    }
    function isOverMax(f) { return !!(f && f.size > maxFileMb() * 1024 * 1024); }
    function fileInfoText(f) {
      if (!f) return "";
      var s = "선택한 파일: " + f.name + " (" + fmtMb(f.size) + ")";
      if (isOverMax(f)) s += " — " + maxFileMb() + "MB를 넘어요. 단무장님께 텔레그램 DM으로 직접 보내 주세요.";
      return s;
    }
    function dmBoxHtml() {
      var dmUrl = safeHttp(cfg && cfg.dmUrl);
      var label = (cfg && cfg.dmLabel) || "단무장 텔레그램 DM";
      var h = '<div class="cm-dm' + (isOverMax(upload.file) ? ' cm-dm-warn' : '') + '" id="cm-dm-box">' +
        '<p class="cm-dm-text">용량이 큰 영상(' + maxFileMb() + 'MB 초과)은 단무장님께 텔레그램 DM으로 직접 보내 주세요.</p>';
      if (dmUrl) h += '<a class="cm-dm-link" href="' + esc(dmUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + ' ↗</a>';
      return h + '</div>';
    }
    function msgHtml() {
      if (!upload.msg) return "";
      var h = esc(upload.msg);
      var u = safeHttp(upload.msgUrl);
      if (u) h += ' <a class="cm-msg-link" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">올린 파일 보기 ↗</a>';
      return h;
    }
    function uploadFormHtml() {
      var isVideo = upload.kind === "video";
      var ready = uploadReady();
      var busy = upload.busy;
      var dis = busy ? " disabled" : "";
      var over = isOverMax(upload.file);
      var h = '<form class="cm-form" id="cm-upload-form" novalidate' + (upload.open ? "" : " hidden") + '>';
      h += '<div class="cm-field">' +
        '<label for="cm-name">이름 <span class="cm-req">필수</span></label>' +
        '<input id="cm-name" name="name" type="text" maxlength="40" autocomplete="name" placeholder="예: 소프라노 단원" value="' + esc(upload.name) + '"' + dis + '>' +
        '<p class="cm-help">게시판에 그대로 표시돼요. 필명도 괜찮아요.</p></div>';
      h += '<fieldset class="cm-field cm-kind"><legend>구분 <span class="cm-req">필수</span></legend>' +
        '<div class="cm-radios">' +
        '<label class="cm-radio' + (!isVideo ? ' cm-radio-on' : '') + '"><input type="radio" name="cm-kind" value="letter"' + (!isVideo ? ' checked' : '') + dis + '><span>✉️ 편지</span></label>' +
        '<label class="cm-radio' + (isVideo ? ' cm-radio-on' : '') + '"><input type="radio" name="cm-kind" value="video"' + (isVideo ? ' checked' : '') + dis + '><span>🎬 영상</span></label>' +
        '</div>' +
        '<p class="cm-help" id="cm-kind-hint">' + KIND_HINT[isVideo ? "video" : "letter"] + '</p></fieldset>';
      h += '<div class="cm-field">' +
        '<label for="cm-title">제목 <span class="cm-req">필수</span></label>' +
        '<input id="cm-title" name="title" type="text" maxlength="120" placeholder="짧게 한 줄로 적어 주세요" value="' + esc(upload.title) + '"' + dis + '>' +
        '<p class="cm-help">카드 제목이 돼요. 짧게 한 줄로 적어 주세요.</p></div>';
      h += '<div class="cm-field">' +
        '<label for="cm-body">편지 내용 <span class="cm-tag' + (isVideo ? '' : ' cm-tag-req') + '" id="cm-body-tag">' + (isVideo ? '선택' : '필수') + '</span></label>' +
        '<textarea id="cm-body" name="body" rows="5" maxlength="5000" placeholder="' + (isVideo ? '영상 소개를 적어 주세요. (선택)' : '편지 내용을 적어 주세요.') + '"' + dis + '>' + esc(upload.body) + '</textarea>' +
        '<p class="cm-help" id="cm-body-hint">' + (isVideo ? '영상이면 짧은 소개를 적어도 좋아요. (선택)' : '편지는 여기에 써 주세요.') + '</p></div>';
      h += '<div class="cm-field cm-file-field' + (isVideo ? ' cm-file-hl' : '') + '" id="cm-file-field">' +
        '<label for="cm-file">영상 파일 <span class="cm-tag' + (isVideo ? ' cm-tag-req' : '') + '" id="cm-file-tag">' + (isVideo ? '필수' : '선택') + '</span></label>' +
        '<input id="cm-file" name="file" type="file" accept="video/*"' + (over ? ' class="cm-file-over"' : '') + dis + '>' +
        '<p class="cm-fileinfo' + (over ? ' cm-file-warn' : '') + '" id="cm-file-info" role="status"' + (upload.file ? '' : ' hidden') + '>' + esc(fileInfoText(upload.file)) + '</p>' +
        dmBoxHtml() + '</div>';
      h += '<div class="cm-hp" aria-hidden="true"><label for="cm-website">웹사이트</label><input id="cm-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>';
      h += '<p class="cm-form-msg' + (upload.msgKind ? ' cm-msg-' + upload.msgKind : '') + '" id="cm-form-msg" role="status" aria-live="polite">' + msgHtml() + '</p>';
      h += '<button type="submit" class="cm-btn' + (ready && !busy ? '' : ' cm-btn-off') + '" id="cm-submit"' + (busy || !ready ? ' disabled' : '') + '>' + (busy ? '올리는 중…' : '올리기') + '</button>';
      h += ready
        ? '<p class="cm-hint">올린 내용은 확인 뒤 이 페이지 카드로 보여요. (보통 1~2분)</p>'
        : '<p class="cm-hint" id="cm-upload-prep" role="status">업로드 스크립트 연결 준비 중 — 관리자가 웹앱 주소를 연결하면 바로 올릴 수 있어요.</p>';
      return h + '</form>';
    }

    // ---- 화면 조각 ----
    var CONCERT = "제3회 정기공연(2027-02-24)";
    function ctaHtml() {
      var url = safeHttp(cfg && cfg.formUrl);
      var h, label;
      if (kind === "letters") {
        return '<section class="cm-cta cm-cta-upload" aria-label="편지·영상 올리기">' +
          '<h2>✍️ 편지·영상 남기기</h2>' +
          '<p>' + CONCERT + ' 연출에 쓸 <strong>편지글</strong>과 <strong>클립 영상</strong>을 모아요. <strong>로그인 없이</strong> 아래 버튼을 눌러 바로 올릴 수 있어요.</p>' +
          '<button type="button" class="cm-btn cm-upload-toggle" id="cm-upload-toggle" aria-expanded="' + (upload.open ? "true" : "false") + '" aria-controls="cm-upload-form">' +
          (upload.open ? '폼 접기 ▴' : '✍️ 편지·영상 올리기') + '</button>' +
          uploadFormHtml() +
          '</section>';
      }
      label = "의견 남기기";
      h = '<section class="cm-cta" aria-label="공연 의견 남기기"><h2>💡 공연 의견 남기기</h2>' +
        '<p>' + CONCERT + '을 더 알차게 만들 아이디어를 자유롭게 남겨 주세요. 무대·연출, 곡·레퍼토리, 홍보 아이디어 모두 환영해요.</p>';
      if (url) {
        h += '<a class="cm-btn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + label + ' ↗</a>' +
          '<p class="cm-hint">접수된 의견은 이 페이지에 카드로 모여 보여요.</p>';
      } else {
        h += '<div class="cm-btn cm-btn-off" role="status">접수 폼 연결 준비 중</div>' +
          '<p class="cm-hint">구글 폼 주소를 연결하면 이 자리에 접수 버튼이 나타나요.</p>';
      }
      return h + '</section>';
    }
    function noticeHtml() {
      if (loadNotice) return '<p class="cm-note cm-note-warn" role="status">' + esc(loadNotice) + '</p>';
      if (mode === "sample") return '<p class="cm-note" role="status">지금은 <strong>예시</strong> 카드로 화면을 미리 보는 중이에요. ' +
        (kind === "letters" ? "업로드 스크립트와 시트를 연결하면" : "구글 폼과 시트를 연결하면") +
        ' 실제 접수 내용이 여기에 표시돼요.</p>';
      return "";
    }
    function chipsHtml() {
      var what = kind === "letters" ? "구분" : "분야";
      return '<div class="cm-chips" role="group" aria-label="' + what + ' 필터">' +
        CHIPS.map(function (c) {
          var on = filter === c[0];
          return '<button type="button" class="cm-chip" data-f="' + c[0] + '" aria-pressed="' + (on ? "true" : "false") + '">' +
            esc(c[1]) + ' <span class="cm-count">' + countOf(c[0]) + '</span></button>';
        }).join("") + '</div>';
    }
    function videoHtml(it) {
      var id = driveId(it.videoUrl);
      var url = safeHttp(firstUrl(it.videoUrl));
      var h = "";
      // 드라이브 링크(또는 예시 카드)만 미리보기 상자를 둔다. 그 밖의 주소는 "영상 열기" 링크만.
      if (it.sample || id) {
        h += '<div class="cm-video" data-id="' + esc(id) + '" data-sample="' + (it.sample ? "1" : "") + '">' +
          '<button type="button" class="cm-video-btn" aria-expanded="false"><span class="cm-play" aria-hidden="true">▶</span><span>' +
          (it.sample ? '영상 보기 (예시)' : '영상 보기') + '</span></button></div>';
      }
      if (it.sample) h += '<div class="cm-video-links"><span class="cm-linkbtn" aria-disabled="true">드라이브에서 열기</span></div>';
      else if (url) h += '<div class="cm-video-links"><a class="cm-linkbtn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + (id ? '드라이브에서 열기 ↗' : '영상 열기 ↗') + '</a></div>' +
        (id ? '<p class="cm-video-note">방금 올린 영상은 드라이브 변환에 몇 분 걸릴 수 있어요.</p>' : '');
      return h;
    }
    function cardHtml(it) {
      var h = '<article class="cm-card"><div class="cm-card-top">';
      if (kind === "letters") {
        var isVideo = it.type === "video";
        h += '<span class="cm-badge' + (isVideo ? ' cm-badge-video' : '') + '">' + (isVideo ? '🎬 영상' : '✉️ 편지') + '</span>';
      } else {
        h += '<span class="cm-badge">' + esc(CAT_LABEL[it.cat] || CAT_LABEL.etc) + '</span>';
      }
      if (it.sample) h += '<span class="cm-sample">예시</span>';
      if (it.dateText) h += '<time class="cm-date">' + esc(it.dateText) + '</time>';
      h += '</div>';
      if (it.title) h += '<h3 class="cm-title">' + esc(it.title) + '</h3>';
      if (it.name) h += '<p class="cm-by">' + esc(it.name) + '</p>';
      if (kind === "letters" && it.videoUrl) h += videoHtml(it);
      if (it.body) h += '<p class="cm-body">' + linkify(it.body) + '</p>';
      return h + '</article>';
    }
    function emptyHtml() {
      if (mode === "empty") {
        return '<p class="cm-state cm-empty">' + (kind === "letters"
          ? "아직 접수된 편지·영상이 없어요. 첫 번째로 남겨 주세요!"
          : "아직 올라온 공연 의견이 없어요. 첫 번째 의견을 남겨 주세요!") + '</p>';
      }
      return '<p class="cm-state cm-empty">' + (kind === "letters"
        ? "이 구분의 편지·영상이 아직 없어요."
        : "이 분야의 의견이 아직 없어요.") + '</p>';
    }

    function render() {
      var shown = items.filter(matches);
      var h = ctaHtml() + noticeHtml();
      if (items.length) h += chipsHtml();
      h += '<div class="cm-list">' + (shown.length ? shown.map(cardHtml).join("") : emptyHtml()) + '</div>';
      root.innerHTML = h;
      bind();
    }

    function bind() {
      [].forEach.call(root.querySelectorAll(".cm-chip"), function (b) {
        b.addEventListener("click", function () {
          filter = b.getAttribute("data-f") || "";
          render();
          var nb = root.querySelector('.cm-chip[data-f="' + filter + '"]');
          if (nb) nb.focus();
        });
      });
      [].forEach.call(root.querySelectorAll(".cm-video-btn"), function (btn) {
        btn.addEventListener("click", function () {
          var box = btn.parentNode;
          var id = box.getAttribute("data-id");
          if (box.getAttribute("data-sample") === "1") { // 예시 카드: 실제 영상 대신 안내 (모바일에서 불필요한 iframe을 만들지 않는다)
            box.className = "cm-video cm-video-msg";
            box.innerHTML = '<p>예시 카드예요. 실제로 접수된 영상은 “영상 보기”를 누르면 이 자리에서 드라이브 미리보기로 재생돼요.</p>';
            return;
          }
          var frame = document.createElement("iframe");
          frame.className = "cm-frame";
          frame.src = "https://drive.google.com/file/d/" + encodeURIComponent(id) + "/preview";
          frame.title = "영상 미리보기";
          frame.setAttribute("allow", "autoplay; fullscreen");
          frame.setAttribute("allowfullscreen", "");
          box.innerHTML = "";
          box.appendChild(frame);
        });
      });
      var tog = root.querySelector("#cm-upload-toggle");
      if (tog) {
        tog.addEventListener("click", function () {
          upload.open = !upload.open;
          render();
          var f = root.querySelector(upload.open ? "#cm-name" : "#cm-upload-toggle");
          if (f) { try { f.focus(); } catch (e) {} }
        });
      }
      var form = root.querySelector("#cm-upload-form");
      if (form) {
        var nameEl = form.querySelector("#cm-name");
        var titleEl = form.querySelector("#cm-title");
        var bodyEl = form.querySelector("#cm-body");
        var fileEl = form.querySelector("#cm-file");
        var clearErr = function () { if (upload.msgKind === "err") setFormMsg(""); };
        if (nameEl) nameEl.addEventListener("input", function () { upload.name = nameEl.value; clearErr(); });
        if (titleEl) titleEl.addEventListener("input", function () { upload.title = titleEl.value; clearErr(); });
        if (bodyEl) bodyEl.addEventListener("input", function () { upload.body = bodyEl.value; clearErr(); });
        [].forEach.call(form.querySelectorAll('input[name="cm-kind"]'), function (r) {
          r.addEventListener("change", function () {
            if (!r.checked) return;
            upload.kind = r.value === "video" ? "video" : "letter";
            if (upload.msgKind === "err") setFormMsg("");
            syncKindUi();
          });
        });
        if (fileEl) fileEl.addEventListener("change", function () {
          upload.file = (fileEl.files && fileEl.files[0]) ? fileEl.files[0] : null;
          if (upload.msgKind === "err") setFormMsg("");
          syncFileUi();
        });
        form.addEventListener("submit", function (ev) { ev.preventDefault(); submitUpload(); });
      }
    }

    // ---- 업로드 폼: 상태 표시·입력 보조 ----
    function setFormMsg(text, kind, url) {
      upload.msg = text || "";
      upload.msgKind = kind || "";
      upload.msgUrl = url || "";
      var el = root.querySelector("#cm-form-msg");
      if (el) {
        el.className = "cm-form-msg" + (upload.msgKind ? " cm-msg-" + upload.msgKind : "");
        el.innerHTML = msgHtml();
      }
    }
    function syncKindUi() {
      var form = root.querySelector("#cm-upload-form"); if (!form) return;
      var isVideo = upload.kind === "video";
      [].forEach.call(form.querySelectorAll(".cm-radio"), function (lb) {
        var input = lb.querySelector("input");
        lb.classList.toggle("cm-radio-on", !!(input && input.checked));
      });
      var ff = form.querySelector("#cm-file-field"); if (ff) ff.classList.toggle("cm-file-hl", isVideo);
      var ft = form.querySelector("#cm-file-tag");
      if (ft) { ft.textContent = isVideo ? "필수" : "선택"; ft.classList.toggle("cm-tag-req", isVideo); }
      var bt = form.querySelector("#cm-body-tag");
      if (bt) { bt.textContent = isVideo ? "선택" : "필수"; bt.classList.toggle("cm-tag-req", !isVideo); }
      var kh = form.querySelector("#cm-kind-hint"); if (kh) kh.textContent = KIND_HINT[isVideo ? "video" : "letter"];
      var bh = form.querySelector("#cm-body-hint"); if (bh) bh.textContent = isVideo ? "영상이면 짧은 소개를 적어도 좋아요. (선택)" : "편지는 여기에 써 주세요.";
      var be = form.querySelector("#cm-body"); if (be) be.placeholder = isVideo ? "영상 소개를 적어 주세요. (선택)" : "편지 내용을 적어 주세요.";
    }
    function syncFileUi() {
      var form = root.querySelector("#cm-upload-form"); if (!form) return;
      var f = upload.file, over = isOverMax(f);
      var info = form.querySelector("#cm-file-info");
      if (info) {
        if (f) { info.hidden = false; info.textContent = fileInfoText(f); }
        else { info.hidden = true; info.textContent = ""; }
        info.classList.toggle("cm-file-warn", over);
      }
      var box = form.querySelector("#cm-dm-box"); if (box) box.classList.toggle("cm-dm-warn", over);
      var fe = form.querySelector("#cm-file"); if (fe) fe.classList.toggle("cm-file-over", over);
    }
    function syncBusyUi(busy) {
      var form = root.querySelector("#cm-upload-form"); if (!form) return;
      var btn = form.querySelector("#cm-submit");
      if (btn) {
        btn.disabled = !!busy || !uploadReady();
        btn.textContent = busy ? "올리는 중…" : "올리기";
        btn.classList.toggle("cm-btn-off", !!busy || !uploadReady());
      }
      [].forEach.call(form.querySelectorAll("input, textarea"), function (el) { if (el.id !== "cm-website") el.disabled = !!busy; });
    }
    function readAsBase64(file) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () {
          var s = String(fr.result || "");
          var i = s.indexOf(",");
          resolve(i >= 0 ? s.slice(i + 1) : s);
        };
        fr.onerror = function () { reject(new Error("read error")); };
        fr.readAsDataURL(file);
      });
    }
    function submitUpload() {
      if (upload.busy) return;
      var form = root.querySelector("#cm-upload-form"); if (!form) return;
      var name = String(upload.name || "").trim();
      var title = String(upload.title || "").trim();
      var body = String(upload.body || "").trim();
      var isVideo = upload.kind === "video";
      var f = upload.file;
      var maxMb = maxFileMb();
      var err = "", focusEl = "";
      if (!name) { err = "이름을 입력해 주세요."; focusEl = "#cm-name"; }
      else if (!title) { err = "제목을 입력해 주세요."; focusEl = "#cm-title"; }
      else if (!isVideo && !body) { err = "편지 내용을 입력해 주세요. 영상이면 구분에서 ‘영상’을 골라 주세요."; focusEl = "#cm-body"; }
      else if (isOverMax(f)) { err = "파일이 " + maxMb + "MB를 넘어요. 용량이 큰 영상은 단무장님께 텔레그램 DM으로 직접 보내 주세요."; focusEl = "#cm-file"; }
      else if (f && f.type && !/^video\//i.test(f.type)) { err = "동영상 파일만 올릴 수 있어요."; focusEl = "#cm-file"; }
      else if (isVideo && !f) { err = "영상 파일을 선택해 주세요. 큰 영상은 단무장님께 텔레그램 DM으로 직접 보내 주세요."; focusEl = "#cm-file"; }
      if (err) {
        setFormMsg(err, "err");
        var box = root.querySelector("#cm-dm-box");
        if (focusEl === "#cm-file" && box) box.classList.add("cm-dm-warn");
        var el = root.querySelector(focusEl);
        if (el) { try { el.focus(); } catch (e) {} }
        return;
      }
      var endpoint = safeHttp(cfg && cfg.uploadEndpoint);
      if (!endpoint) { setFormMsg("업로드 스크립트 연결 준비 중이에요.", "err"); return; }
      upload.busy = true;
      syncBusyUi(true);
      setFormMsg(f ? "영상(" + fmtMb(f.size) + ")을 올리고 있어요. 잠시만 기다려 주세요…" : "편지를 올리고 있어요. 잠시만 기다려 주세요…", "busy");
      var hp = form.querySelector("#cm-website");
      var payload = { name: name, kind: upload.kind, title: title, body: body, file: null, website: hp ? hp.value : "" };
      var p = f ? readAsBase64(f).then(function (b64) {
        payload.file = { name: f.name, type: f.type || "video/mp4", size: f.size, data: b64 };
      }) : Promise.resolve();
      p.then(function () {
        return fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(payload)
        });
      }).then(function (res) {
        if (!res.ok) return null;
        return res.json();
      }).then(function (data) {
        if (!data || !data.ok) throw { userMessage: (data && data.error) || "" };
        upload.busy = false;
        upload.kind = "letter"; upload.title = ""; upload.body = ""; upload.file = null;
        upload.msg = f
          ? "✅ 올렸어요! 고맙습니다. 목록에는 잠시 뒤(1~2분) 반영되고, 방금 올린 영상은 드라이브 변환에 몇 분 더 걸려요."
          : "✅ 올렸어요! 고맙습니다. 목록에는 잠시 뒤(1~2분) 반영돼요.";
        upload.msgKind = "ok";
        upload.msgUrl = safeHttp(data.fileUrl);
        render();
      }).catch(function (e) {
        upload.busy = false;
        syncBusyUi(false);
        setFormMsg((e && e.userMessage) || "올리지 못했어요. 잠시 후 다시 시도해 주세요.", "err");
      });
    }

    function load() {
      root.innerHTML = '<p class="cm-state" role="status">불러오는 중…</p>';
      fetch(opt.configUrl, { cache: "no-cache" })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (c) {
          cfg = c || {};
          var samples = (Array.isArray(cfg.samples) ? cfg.samples : []).map(sampleItem);
          var csv = safeHttp(cfg.sheetCsvUrl);
          if (!csv) {
            mode = "sample"; items = sortItems(samples.slice()); loadNotice = ""; render(); return;
          }
          return fetch(csv, { cache: "no-cache" })
            .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
            .then(function (t) {
              var live = rowsToItems(kind, parseCsv(t));
              if (live === null) throw new Error("format");
              if (live.length) { mode = "live"; items = live; loadNotice = ""; }
              else { mode = "empty"; items = []; loadNotice = ""; }
              render();
            })
            .catch(function () {
              mode = "sample"; items = sortItems(samples.slice());
              loadNotice = "실시간 목록을 불러오지 못해 예시 데이터를 보여 주고 있어요.";
              render();
            });
        })
        .catch(function () {
          root.innerHTML = '<div class="cm-state cm-err" role="status">목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.' +
            '<button type="button" class="cm-btn cm-btn-retry" id="cm-retry">다시 시도</button></div>';
          var b = root.querySelector("#cm-retry");
          if (b) b.addEventListener("click", load);
        });
    }
    load();
  }
  window.Community = { init: init };
})();

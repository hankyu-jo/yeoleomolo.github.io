/**
 * 여러모로 합창단 — 편지·영상 무로그인 업로드 (Google Apps Script 웹앱)
 * ------------------------------------------------------------------
 * 하는 일
 *  - letters.html 의 [✍️ 편지·영상 올리기] 폼이 보내는 JSON을 받아
 *    ① 영상 파일은 지정한 드라이브 폴더(DRIVE_FOLDER_ID)에 저장하고,
 *    ② 접수 한 줄을 지정한 구글 시트(SHEET_ID / SHEET_NAME)에 덧붙인다.
 *  - 응답: { ok: true, fileUrl, message } 또는 { ok: false, error }
 *
 * [설치 순서 — 5분]
 *  1. 시트 준비: 빈 스프레드시트를 만든다(예: `여러모로-편지영상-업로드`).
 *     시트 주소 .../spreadsheets/d/{SHEET_ID}/edit 의 {SHEET_ID}를 아래 SHEET_ID에 넣는다.
 *     탭 이름(예: `편지영상`)을 SHEET_NAME에 넣는다.
 *     첫 행(A1:F1)에 헤더를 넣어 두면 좋다(비워 두면 첫 접수 때 이 스크립트가 만든다):
 *       타임스탬프 | 이름 | 구분 | 제목 | 편지 내용 | 영상 파일
 *  2. 업로드 폴더 준비: 드라이브에 폴더를 만든다(예: `여러모로-편지영상-업로드`).
 *     폴더 주소 .../folders/{DRIVE_FOLDER_ID} 의 값을 아래 DRIVE_FOLDER_ID에 넣는다.
 *     ⚠️ 이 폴더만 "링크가 있는 모든 사용자 · 보기"로 공유한다.
 *        (드라이브 전체·시트·다른 폴더는 공유하지 않는다.)
 *  3. script.google.com → 새 프로젝트 → 이 파일 전체를 붙여 넣고 위 CONFIG 3개를 채운다 → 저장.
 *  4. 배포 → 새 배포 → 유형: 웹 앱
 *       - 설명: 여러모로 편지·영상 업로드
 *       - 실행 사용자: 나 (Me)
 *       - 액세스 권한: 모든 사용자 (Anyone)   ← 단원이 구글 로그인 없이 올릴 수 있게
 *     → 배포 → 웹 앱 URL(…/exec) 복사.
 *     (코드를 고치면 배포 → 배포 관리 → 편집 → 버전: 새 버전 → 배포 로 다시 배포해야 반영된다.)
 *  5. 복사한 URL을 data/letters.json 의 "uploadEndpoint" 에 붙여 넣는다.
 *  6. 시트 → 파일 → 공유 → 웹에 게시 → CSV 로 게시한 주소를 "sheetCsvUrl" 에 붙여 넣는다.
 *
 * [보안 메모]
 *  - 이 스크립트에는 비밀값이 없다. "모든 사용자" 배포라 누구나 URL로 POST할 수 있으므로
 *    이름·제목 길이, 파일 크기(MAX_FILE_BYTES), 동영상 MIME(video/*)을 서버에서 다시 검사한다.
 *  - 브라우저는 CORS 프리플라이트(OPTIONS)를 피하려고 Content-Type: text/plain;charset=utf-8 로 POST한다.
 *    Apps Script 웹앱 응답에는 사용자 지정 Access-Control-Allow-Origin 헤더를 붙일 수 없어
 *    ALLOWED_ORIGIN 같은 출처 제한은 서버에서 강제할 수 없다(아래 ALLOWED_ORIGIN은 참고용 기록).
 *  - 업로드 파일은 지정 폴더에만 생기고 "링크가 있는 모든 사용자 · 보기"로 공유된다(페이지 미리보기 재생용).
 *  - 시트 CSV 게시 주소는 시트 전체를 공개한다. 전화번호·이메일 같은 개인정보 열을 만들지 않는다.
 */

// ── CONFIG (여기 3개만 채우면 된다) ──────────────────────────────
var SHEET_ID = '여기에_시트_ID';
var SHEET_NAME = '편지영상';
var DRIVE_FOLDER_ID = '여기에_업로드_폴더_ID';
var ALLOWED_ORIGIN = 'https://yeoleomolo.github.io'; // 참고용(응답 헤더로 강제할 수 없음 — 위 보안 메모)

var MAX_FILE_BYTES = 35 * 1024 * 1024; // 35MB — Apps Script 요청 본문(약 50MB) 한도 안쪽의 실용 상한
var MAX_NAME_LEN = 40;
var MAX_TITLE_LEN = 120;
var MAX_BODY_LEN = 5000;
var HEADER = ['타임스탬프', '이름', '구분', '제목', '편지 내용', '영상 파일'];
var TZ = 'Asia/Seoul';

function doGet(e) {
  return json_({ ok: true, service: 'yeoleomolo-letters-upload' });
}

function doPost(e) {
  try {
    var payload = parsePayload_(e);
    if (payload === null) return fail_('요청 형식이 올바르지 않습니다.');
    // 숨은 칸(허니팟)이 채워졌으면 봇으로 보고 저장하지 않는다(조용히 성공 응답).
    if (String(payload.website || '')) return json_({ ok: true, fileUrl: '', message: '접수되었습니다.' });

    var name = clean_(payload.name);
    var kindRaw = clean_(payload.kind);
    var kind;
    if (/^(video|영상|동영상)$/i.test(kindRaw)) kind = 'video';
    else if (!kindRaw || /^(letter|편지)$/i.test(kindRaw)) kind = 'letter';
    else return fail_('구분은 편지 또는 영상만 가능합니다.');
    var title = clean_(payload.title);
    var body = String(payload.body == null ? '' : payload.body).replace(/\r\n/g, '\n').trim();

    if (!name) return fail_('이름을 입력해 주세요.');
    if (name.length > MAX_NAME_LEN) return fail_('이름은 ' + MAX_NAME_LEN + '자 이하로 적어 주세요.');
    if (!title) return fail_('제목을 입력해 주세요.');
    if (title.length > MAX_TITLE_LEN) return fail_('제목은 ' + MAX_TITLE_LEN + '자 이하로 적어 주세요.');
    if (body.length > MAX_BODY_LEN) return fail_('내용은 ' + MAX_BODY_LEN + '자 이하로 적어 주세요.');
    if (kind === 'letter' && !body) return fail_('편지 내용을 입력해 주세요.');

    var fileUrl = '';
    var file = payload.file;
    var hasFile = !!(file && (file.data || file.name));
    if (hasFile) {
      var mime = clean_(file.type) || 'application/octet-stream';
      if (!/^video\//i.test(mime)) return fail_('동영상 파일만 올릴 수 있어요.');
      var data = String(file.data || '');
      var comma = data.indexOf(',');
      if (data.indexOf('data:') === 0 && comma > 0) data = data.slice(comma + 1); // Data URL로 와도 받아 준다
      data = data.replace(/\s+/g, '');
      if (!data) return fail_('파일 내용이 비어 있습니다.');
      var pad = (data.match(/=+$/) || [''])[0].length;
      var bytes = Math.floor(data.length * 3 / 4) - pad;
      if (bytes > MAX_FILE_BYTES || Number(file.size || 0) > MAX_FILE_BYTES) {
        return fail_('파일이 ' + mb_(MAX_FILE_BYTES) + 'MB를 넘어요. 단무장님께 텔레그램 DM으로 직접 보내 주세요.');
      }
      if (!isConfigured_(DRIVE_FOLDER_ID)) return fail_('업로드 폴더(DRIVE_FOLDER_ID)가 설정되지 않았습니다.');

      var folder = DriveApp.getFolderById(DRIVE_FOLDER_ID);
      var blob = Utilities.newBlob(Utilities.base64Decode(data), mime, fileName_(name, file.name));
      var created = folder.createFile(blob);
      try {
        created.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); // 페이지 미리보기 재생용
      } catch (shareErr) {
        console.warn('공유 설정을 하지 못했습니다(폴더 공유를 상속할 수 있음): ' + shareErr);
      }
      fileUrl = 'https://drive.google.com/file/d/' + created.getId() + '/view';
    } else if (kind === 'video') {
      return fail_('영상 파일을 선택해 주세요. 큰 영상은 단무장님께 텔레그램 DM으로 직접 보내 주세요.');
    }

    if (!isConfigured_(SHEET_ID)) return fail_('시트(SHEET_ID)가 설정되지 않았습니다.');
    var sheet = getSheet_();
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      if (sheet.getLastRow() === 0) sheet.appendRow(HEADER);
      sheet.appendRow([
        new Date(),
        defuse_(name),
        kind === 'video' ? '영상' : '편지',
        defuse_(title),
        defuse_(body),
        fileUrl
      ]);
    } finally {
      lock.releaseLock();
    }

    return json_({
      ok: true,
      fileUrl: fileUrl,
      message: kind === 'video' ? '영상이 접수되었습니다. 잠시 뒤 목록에 표시돼요.' : '편지가 접수되었습니다. 잠시 뒤 목록에 표시돼요.'
    });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return fail_('처리 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.');
  }
}

// ── helpers ─────────────────────────────────────────────────────
function parsePayload_(e) {
  var raw = e && e.postData && e.postData.contents ? e.postData.contents : '';
  if (!raw) return null;
  try {
    var p = JSON.parse(raw);
    return p && typeof p === 'object' ? p : null;
  } catch (err) {
    return null;
  }
}
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(msg) {
  return json_({ ok: false, error: msg });
}
function clean_(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function isConfigured_(v) {
  return !!v && !/^여기에/.test(String(v));
}
function mb_(bytes) {
  return Math.round(bytes / (1024 * 1024));
}
// 시트 수식 주입 방지: 셀 값이 = + - @ 로 시작하면 앞에 ' 를 붙여 글자로 저장한다.
function defuse_(s) {
  var t = String(s == null ? '' : s);
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}
// 파일 이름: {yyyyMMdd_HHmm}_{이름}_{원래파일명}.{확장자} — 경로·특수문자 제거
function fileName_(name, original) {
  var stamp = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmm');
  var orig = String(original || 'video').replace(/^.*[\\\/]/, '');
  var ext = '';
  var m = orig.match(/(\.[A-Za-z0-9]{1,8})$/);
  if (m) { ext = m[1].toLowerCase(); orig = orig.slice(0, orig.length - ext.length); }
  var scrub = function (s) {
    return String(s || '').replace(/[\\\/:*?"<>|#%&{}$!'@+`=]/g, ' ').replace(/\s+/g, ' ').trim();
  };
  var who = scrub(name).slice(0, 24) || '단원';
  var what = scrub(orig).slice(0, 60) || 'video';
  return stamp + '_' + who + '_' + what + ext;
}
function getSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  return sh;
}

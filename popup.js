// chatgpt.com のタブでは右パネルを開閉し、それ以外では案内を出す。
//
// 判定は URL ではなく「content script が応答するか」で行う。
// 以前は chrome.action.setPopup をタブの URL で切り替えていたが、
// ・tab.url が undefined になるタイミングで chatgpt.com を「別サイト」と誤判定する
// ・拡張を再読み込みした直後は content script がいないため送信が失敗し、
//   onClicked の保険が chatgpt.com でも案内ポップアップを開いてしまう
// という取りこぼしがあった。content script（chatgpt.com にしか存在しない）の
// 応答を唯一の判定にすることで、タブ切り替え・ページ遷移の追随漏れもなくなる。
window.applyPageI18n?.();

const guide = document.getElementById('guide');

document.getElementById('open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://chatgpt.com/' });
  window.close();
});

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs && tabs[0];
  if (!tab?.id) return showGuide();
  chrome.tabs.sendMessage(tab.id, { type: 'cpm-toggle' }, () => {
    if (chrome.runtime.lastError) return showGuide(); // 応答なし = 別サイト
    window.close(); // chatgpt.com = パネルを開閉してポップアップは閉じる
  });
});

function showGuide() {
  guide.hidden = false;
}

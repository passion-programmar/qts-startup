// The Bids page's 👁 (2026-11-30): shows one résumé PDF in Chrome's own PDF viewer. The background read it
// from QTS_Resume on this PC (whichever Chrome saved it) and keeps it for this tab under a one-time token.
(async () => {
  const message = document.getElementById('message');
  const token = new URLSearchParams(location.search).get('token') || '';
  const reply = await chrome.runtime.sendMessage({ type: 'QTS_TAKE_RESUME_PDF', token }).catch(() => null);
  if (!reply?.ok || typeof reply.base64 !== 'string') {
    message.textContent = reply?.error || 'The résumé could not be opened. Click the eye on the Bids page again.';
    return;
  }
  const bytes = Uint8Array.from(atob(reply.base64), (character) => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  document.title = reply.name || 'Résumé';
  const frame = document.createElement('iframe');
  frame.title = reply.name || 'Résumé';
  frame.src = url;
  message.replaceWith(frame);
})();

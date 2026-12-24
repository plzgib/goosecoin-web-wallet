// The Wallet tab's link to the GOOSE faucet, a site that is not the wallet's: a plain link to the one address the build
// was given (FAUCET in build.py), with nothing of the wallet in it. Without an address there is no button and no line.
import NET from './net.js';

const LABEL = 'Faucet';
const NOTE = 'Opens another site that is not part of this wallet.';

if (NET.faucet) {
  // the screens draw the tab anew each time it opens: the line is put back under Send and Receive before it shows
  const add = () => {
    const acts = document.querySelector('.acts-hm');
    if (!acts || document.querySelector('.w-faucet')) return;
    acts.insertAdjacentHTML('afterend', `<p class="w-faucet"><a class="btn sm" href="${NET.faucet}" target="_blank" rel="noopener noreferrer" `
      + `referrerpolicy="no-referrer" aria-describedby="w-faucet-note">${LABEL}</a><span id="w-faucet-note">${NOTE}</span></p>`);
  };
  new MutationObserver(add).observe(document.body, { childList: true, subtree: true });
  add();
}

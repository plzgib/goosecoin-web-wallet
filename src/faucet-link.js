// The Faucet tab is a plain link to the one address the build was given (FAUCET in build.py), with nothing of the
// wallet in it. Without an address there is no tab.
import NET from './net.js';

const LABEL = 'Faucet';
const NOTE = 'Opens another site that is not part of this wallet.';

if (NET.faucet) {
  // The screens draw both bars together. Only a new bar needs the link; data-tab belongs to the wallet's own pages.
  const add = () => {
    for (const id of ['tabbar', 'rail']) {
      const bar = document.getElementById(id), note = `${id}-faucet-note`;
      if (!bar || document.getElementById(note)) continue;
      // art.js has drawn the egg by now. The language packs translate title and text, including the hidden description.
      bar.querySelector('[data-tab="pool"]')?.insertAdjacentHTML('afterend',
        `<a class="nav" href="${NET.faucet}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" `
        + `title="${NOTE}" aria-describedby="${note}"><svg viewBox="0 0 24 24" aria-hidden="true">${ART.ICON.faucet}`
        + `<path d="M17.5 1.5h5v5m0-5-5 5"/></svg><span>${LABEL}</span><span hidden id="${note}">${NOTE}</span></a>`);
    }
  };
  new MutationObserver(add).observe(document.getElementById('root'), { childList: true, subtree: true });
  add();
}

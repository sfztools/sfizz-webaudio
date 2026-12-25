// SPDX-License-Identifier: MIT

// The page which plays a whole instrument, given by its "sfz" parameter.

const AVL = 'https://github.com/studiorack/avl-drumkits/blob/b06cb2c27359cbc68a830a82bddced05bd73d1a0/';
const AVL_CREDITS = 'AVL Drumkits by Glen MacArthur, CC BY-SA 3.0.';
const INSTRUMENTS = [
  { name: 'AVL Drumkits: Black Pearl, 5 pieces', url: `${AVL}Black_Pearl_5pc.sfz`, credits: AVL_CREDITS },
  { name: 'AVL Drumkits: Black Pearl, 4 pieces', url: `${AVL}Black_Pearl_4pc.sfz`, credits: AVL_CREDITS },
  { name: 'AVL Drumkits: Red Zeppelin, 5 pieces', url: `${AVL}Red_Zeppelin_5pc.sfz`, credits: AVL_CREDITS },
  { name: 'AVL Drumkits: Red Zeppelin, 4 pieces', url: `${AVL}Red_Zeppelin_4pc.sfz`, credits: AVL_CREDITS },
];

const form = document.querySelector('form');
const choice = form.querySelector('select');
const address = form.querySelector('input');

choice.append(...INSTRUMENTS.map(({ name, url }) => new Option(name, url)), new Option('Another instrument', ''));

function show(url) {
  const instrument = INSTRUMENTS.find((candidate) => candidate.url === url);
  choice.value = instrument ? url : '';
  address.value = url;
  document.querySelector('#credits').textContent = instrument?.credits ?? '';
  const player = document.createElement('sfizz-player');
  player.setAttribute('src', url);
  document.querySelector('#instrument').replaceChildren(player);
}

function open(url) {
  history.pushState(null, '', `?${new URLSearchParams({ sfz: url })}`);
  show(url);
}

const showCurrent = () => show(new URLSearchParams(location.search).get('sfz') || INSTRUMENTS[0].url);

choice.addEventListener('change', () => {
  if (choice.value) {
    open(choice.value);
  } else {
    address.value = '';
    address.focus();
  }
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  open(address.value);
});
window.addEventListener('popstate', showCurrent);
showCurrent();

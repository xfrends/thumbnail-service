const $ = (selector) => document.querySelector(selector);
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

let templates = [];
let thumbnails = [];
let brands = [];
let account = null;
let settings = null; // keys of other platforms, without the keys themselves
let draft = null; // logos of the brand in the editor, as data URLs
let editing = null; // id of the brand in the editor, null for a new one
let step = null; // step of the stepper, null when an existing brand is edited
let reached = 0; // furthest step visited
let found = null; // what the website import returned
let revision = 0; // changes when a brand is saved, so template previews reload
let current = null; // thumbnail on screen
let selected = null; // version number on screen
let busy = false;

async function api(path, { method = 'GET', body } = {}) {
  const form = body instanceof FormData; // the browser sets its own content type for a form
  const response = await fetch(`/api${path}`, { method, ...(form ? { body } : body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    .catch(() => { throw new Error('Cannot reach the server'); });
  const payload = await response.json().catch(() => ({}));
  if (response.ok) return payload.data;
  if (response.status === 401 && path !== '/session') showLogin();
  throw Object.assign(new Error(payload.error ?? `HTTP ${response.status}`), { status: response.status });
}

/** Run one slow action at a time, with its button showing what is going on. */
async function during(button, label, errorNode, action) {
  if (busy) return;
  busy = true;
  const original = [...button.childNodes];
  errorNode.textContent = '';
  button.textContent = label;
  const locked = [...document.querySelectorAll('#shell button')].filter((item) => !item.disabled);
  locked.forEach((item) => { item.disabled = true; });
  document.body.classList.add('busy');
  try { await action(); } catch (error) { errorNode.textContent = error.message; } finally {
    busy = false;
    button.replaceChildren(...original);
    locked.forEach((item) => { item.disabled = false; });
    document.body.classList.remove('busy');
  }
}

function ask(message, action) {
  const dialog = $('#confirm');
  dialog.querySelector('p').textContent = message;
  dialog.querySelector('[value=yes]').textContent = action;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true }));
}

const version = () => current.versions.find((item) => item.version === selected);
const templateName = (id) => templates.find((item) => item.id === id)?.name ?? id;

/** The code field shows up once email and password are right and TOTP is on. */
function askCode(on) { $('#login-code-row').hidden = !on; $('#login-code').required = on; $('#login-code').value = ''; if (on) $('#login-code').focus(); }

/** The registration form while there is no account yet, otherwise the login. */
async function showLogin() {
  const { needed } = await api('/setup').catch(() => ({ needed: false }));
  $('#shell').hidden = true;
  $('#login').hidden = needed;
  askCode(false);
  $('#setup').hidden = !needed;
  $(needed ? '#setup-email' : '#login-email').focus();
}

let toastTimer;
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('on'), 4000);
}

const image = (props) => el('img', { alt: '', width: 1200, height: 630, loading: 'lazy', ...props });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const icon = (path) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  svg.firstChild.setAttribute('d', path);
  return svg;
};
const ICONS = {
  split: 'M4 5h16v14H4zM13 5v14M6.500 10h4M6.500 13.500h3', cover: 'M4 5h16v14H4zM4 13l4-3.500 4.500 4L15.500 11l4.500 4M7 16.500h4',
  light: 'M4 5h16v14H4zM12.500 8h5v8h-5zM6.500 10.500h3.500M6.500 13.500h2.500', spotlight: 'M4 5h16v14H4zM12 13a2.500 2.500 0 100-5 2.500 2.500 0 000 5zM8.500 16h7',
  banner: 'M4 5h16v14H4zM6.500 13.500h11M6.500 16.500h7', panel: 'M4 5h16v14H4zM6.500 11h7v5.500h-7z', editorial: 'M4 5h16v14H4zM10.500 5v14M13 10h4.500M13 13.500h3',
  diagonal: 'M4 5h16v14H4zM14 5l-3 14M6.500 10h3.500M6.500 13.500h2.500', window: 'M4 5h16v14H4zM4 9h16M6.500 7h.010M9 7h.010', polaroid: 'M6 4h12v16H6zM8.500 6.500h7v8h-7z',
  arch: 'M7 20v-9a5 5 0 0110 0v9zM4 20h16', strip: 'M4 5h16v14H4zM4 11.500h16M6.500 15.500h8',
  type: 'M5 8V5h14v3M12 5v14M9 19h6', gradient: 'M4 5h16v14H4zM8 10.500h8M9.500 13.500h5', grid: 'M4 5h16v14H4zM9.300 5v14M14.700 5v14M4 12h16', poster: 'M4 5h16v14H4zM6.500 8.500h9M6.500 11.500h6M4 15.500h16',
  quote: 'M10 7c-3 1-4.500 3-4.500 6v4H10v-4.500H7.500M18.500 7c-3 1-4.500 3-4.500 6v4h4.500v-4.500H16', more: 'M5 12h14M13 6l6 6-6 6', other: 'M4 5h16v14H4z',
  add: 'M12 5v14M5 12h14', revise: 'M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19zM13.500 7l3.500 3.500', download: 'M12 4v11M7.500 10.500L12 15l4.500-4.500M5 20h14', remove: 'M4.500 7h15M9.500 7V4h5v3M6.500 7l1 13h9l1-13M10.500 11v5M13.500 11v5',
};
const moment = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const daysAgo = (count) => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() - count); };

function showHome() {
  current = null;
  show('home');
  $('#ai-missing').hidden = settings.cloudflare.ready;
  // Two rows; the last place leads to the full list.
  const quick = (href, title, path, name) => el('a', { href, title }, icon(path), el('span', { textContent: name }));
  $('#quick').replaceChildren(...templates.slice(0, 9).map((item) => quick(`#/new/${item.id}`, item.description, ICONS[item.id] ?? ICONS.other, item.name)), quick('#/new', 'Choose from all templates', ICONS.more, `All ${templates.length} templates`));
  const events = thumbnails.flatMap((item) => item.versions.map((entry) => ({ entry, at: new Date(entry.created_at) })));
  $('#stats').hidden = !events.length;
  if (events.length) renderChart(events);
  renderRecent();
  renderBrandCard(brands.find((brand) => brand.is_default) ?? brands[0]);
}

function renderChart(events) {
  const days = Array.from({ length: 14 }, (_, index) => {
    const from = daysAgo(13 - index); const to = daysAgo(12 - index);
    const made = events.filter(({ at }) => at >= from && at < to);
    return { label: shortDay.format(from), count: made.length, revised: made.filter(({ entry }) => entry.version > 1).length };
  });
  const top = Math.max(4, 2 * Math.ceil(Math.max(...days.map(({ count }) => count)) / 2));
  $('#stats-total').textContent = days.reduce((sum, { count }) => sum + count, 0);
  const plot = el('div', { className: 'plot' }, ...days.map((item, index) => {
    const bar = el('i');
    bar.style.height = `${(item.count / top) * 100}%`;
    const tip = el('span', { className: 'tip' }, el('b', { textContent: `${item.count} ${item.count === 1 ? 'image' : 'images'}` }), `${item.label}${item.revised ? `, ${item.revised} revised` : ''}`);
    return el('div', { className: `day${item.count ? '' : ' none'}${index < 2 ? ' first' : index > 11 ? ' last' : ''}` }, bar, tip, el('small', { textContent: item.label }));
  }));
  plot.setAttribute('role', 'img');
  plot.setAttribute('aria-label', days.filter(({ count }) => count).map(({ label, count }) => `${label}: ${count} ${count === 1 ? 'image' : 'images'}`).join(', ') || 'No images in the last 14 days');
  const scale = el('div', { className: 'scale' }, ...[top, top / 2, 0].map((value) => el('span', { textContent: value })));
  scale.setAttribute('aria-hidden', 'true');
  $('#chart').replaceChildren(scale, plot);
}

function renderRecent() {
  $('#recent').replaceChildren(...thumbnails.slice(0, 4).map((item) => {
    const last = item.versions.at(-1);
    const remove = el('button', { type: 'button', title: 'Delete', ariaLabel: `Delete ${item.title}` }, icon(ICONS.remove));
    remove.addEventListener('click', async () => {
      const problem = el('p');
      if (await removeThumbnail(item.id, remove, '…', problem)) showHome(); else if (problem.textContent) toast(problem.textContent);
    });
    return el('div', { className: 'row' },
      el('a', { className: 'face', href: `#/t/${item.id}` }, image({ src: last.image_url }), el('span', {}, el('b', { textContent: item.title }), el('small', { textContent: `${item.brand.name} · ${day.format(new Date(item.created_at))}` }))),
      el('div', { className: 'reveal' }, el('a', { href: last.images.webp, download: `thumbnail-${item.id}-v${last.version}.webp`, title: 'Download WebP', ariaLabel: `Download ${item.title}` }, icon(ICONS.download)), remove));
  }));
  if (!thumbnails.length) $('#recent').append(el('div', { className: 'empty' }, el('p', { textContent: 'No thumbnails yet.' })));
}

function renderBrandCard(brand) {
  const card = el('a', { className: 'brand-card', href: `#/brands/${brand.id}` }, el('b', { textContent: brand.name }), el('span', { textContent: brand.url || brand.id }),
    el('span', { className: 'dots' }, ...COLORS.map((name) => { const dot = el('i'); dot.style.background = brand[name]; return dot; })));
  card.style.backgroundColor = brand.accent;
  card.style.color = contrast(brand.accent, '#ffffff') >= contrast(brand.accent, '#141414') ? '#ffffff' : '#141414';
  $('#brand-card').replaceChildren(card);
}

function showGallery() {
  current = null;
  show('gallery');
  const query = $('#search').value.trim().toLowerCase();
  const shown = thumbnails.filter((item) => item.title.toLowerCase().includes(query));
  $('#gallery-grid').replaceChildren(...shown.map((item) => el('a', { className: 'tile', href: `#/t/${item.id}` },
    image({ src: item.versions.at(-1).image_url }), el('b', { textContent: item.title }),
    el('small', { textContent: [item.brand.name, day.format(new Date(item.created_at)), item.versions.length > 1 && `${item.versions.length} versions`].filter(Boolean).join(' · ') }))));
  $('#gallery-empty').hidden = shown.length > 0;
  $('#gallery-empty p').textContent = thumbnails.length ? 'No matching titles.' : 'No thumbnails yet.';
  $('#gallery-empty a').hidden = thumbnails.length > 0;
}

function renderTemplates(name, brandId, chosen) {
  const query = `?v=${revision}${brands.some((brand) => brand.id === brandId) ? `&brand=${brandId}` : ''}`;
  const holder = document.querySelector(`.templates[data-name=${name}]`);
  const radio = (item) => {
    const input = el('input', { type: 'radio', name, value: item.id, checked: item.id === chosen });
    if (holder.dataset.form) input.setAttribute('form', holder.dataset.form); // the cards sit outside this form
    return input;
  };
  holder.replaceChildren(...templates.map((item) => el('label', { title: item.description },
    radio(item),
    el('span', {}, el('img', { loading: 'lazy', src: item.preview_url + query, alt: '', width: 1200, height: 630 }), el('b', { textContent: item.name })))));
}

/** The choice between a drawn and an uploaded picture. It is hidden while a text-only template is picked. */
function pictureField(id, templateName) {
  const root = $(`#${id}`);
  const [drop, input, preview] = [root.querySelector('.drop'), root.querySelector('.file'), root.querySelector('img')];
  const errorNode = root.closest('form').querySelector('.error');
  const modes = [...root.querySelectorAll('[type=radio]')];
  let file = null;
  const mode = () => (root.hidden ? null : modes.find((item) => item.checked).value);
  const choose = (next) => {
    if (preview.src) URL.revokeObjectURL(preview.src);
    file = next;
    input.value = '';
    preview.hidden = !file;
    if (file) preview.src = URL.createObjectURL(file); else preview.removeAttribute('src');
    root.querySelector('.actions .button').textContent = file ? 'Choose another file' : 'Choose file';
  };
  const pick = (next) => {
    if (!next) return;
    errorNode.textContent = !['image/png', 'image/jpeg', 'image/webp'].includes(next.type) ? 'The picture must be PNG, JPEG, or WebP' : next.size > 10 * 1024 * 1024 ? 'The picture must be 10 MB or smaller' : '';
    if (!errorNode.textContent) choose(next);
  };
  const update = () => {
    const chosen = root.closest('form').elements[templateName]?.value;
    root.hidden = templates.find((item) => item.id === chosen)?.uses_ai === false;
    drop.hidden = mode() !== 'upload';
  };
  input.addEventListener('change', () => pick(input.files[0]));
  root.closest('section').addEventListener('change', ({ target }) => { if (modes.includes(target) || target.name === templateName) update(); });
  for (const type of ['dragover', 'dragleave', 'drop']) drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.classList.toggle('over', type === 'dragover');
    if (type === 'drop') pick(event.dataTransfer.files[0]);
  });
  return {
    mode, update,
    file: () => (mode() === 'upload' ? file : null),
    reset(value) { choose(null); for (const item of modes) item.checked = item.value === value; update(); },
  };
}
const createPicture = pictureField('create-picture', 'create-template');
const revisePicture = pictureField('revise-picture', 'revise-template');

/** JSON, or a form when there is a picture to send. */
function withPicture(body, file) {
  if (!file) return body;
  const form = new FormData();
  for (const [name, value] of Object.entries(body)) form.append(name, value);
  form.append('image', file);
  return form;
}

const NAV = { home: 'home', gallery: 'gallery', create: 'gallery', detail: 'gallery', brands: 'brands', 'brand-editor': 'brands', integrations: 'integrations', settings: 'settings', profile: 'profile' };
function show(id) {
  const changed = $(`#${id}`).hidden;
  for (const section of Object.keys(NAV)) $(`#${section}`).hidden = section !== id;
  for (const link of document.querySelectorAll('[data-nav]')) { if (link.dataset.nav === NAV[id]) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); }
  if (id !== 'integrations') { $('#key-new').hidden = true; $('#key-value').value = ''; }
  if (id !== 'gallery') $('#search').value = '';
  if (changed) scrollTo(0, 0);
}
const pickBrand = (template) => {
  renderTemplates('create-template', $('#brand').value, templates.some((item) => item.id === template) ? template : brands.find((brand) => brand.id === $('#brand').value).default_template);
  createPicture.update();
};

function showCreate(template) {
  current = null;
  show('create');
  const picked = $('#brand').value;
  $('#brand').replaceChildren(...brands.map((brand) => el('option', { value: brand.id, textContent: brand.name })));
  if (brands.some((brand) => brand.id === picked)) $('#brand').value = picked;
  pickBrand(template);
  createPicture.reset(settings.cloudflare.ready ? 'ai' : 'upload');
}

function showDetail(thumbnail, number = thumbnail.versions.at(-1).version) {
  current = thumbnail;
  selected = number;
  thumbnails = thumbnails.some((item) => item.id === thumbnail.id) ? thumbnails.map((item) => (item.id === thumbnail.id ? thumbnail : item)) : [thumbnail, ...thumbnails];
  show('detail');
  $('#revise-form .error').textContent = '';
  renderVersion();
}

function renderDownload() {
  const format = $('#format').value;
  $('#download').href = version().images[format];
  $('#download').download = `thumbnail-${current.id}-v${selected}.${format === 'jpeg' ? 'jpg' : format}`;
}

function renderVersion() {
  const item = version();
  $('#detail-title').textContent = current.title;
  $('#preview').src = item.image_url;
  $('#preview').alt = `Version ${item.version}: ${item.headline}`;
  renderDownload();
  $('#versions').replaceChildren(...current.versions.map((entry) => {
    const button = el('button', { type: 'button', onclick: () => { selected = entry.version; renderVersion(); } }, el('img', { src: entry.image_url, alt: '', width: 1200, height: 630 }), `v${entry.version}`);
    button.setAttribute('aria-pressed', String(entry.version === selected));
    return button;
  }));
  const facts = [['Brand', current.brand.name], ['Template', templateName(item.template)], ['Picture', templates.find(({ id }) => id === item.template)?.uses_ai && { ai: 'AI illustration', upload: 'Uploaded' }[item.image_source]], ['Revision comment', item.comment && `${item.comment} (from v${item.from_version})`]];
  $('#facts').replaceChildren(...facts.filter(([, value]) => value).flatMap(([name, value]) => [el('dt', { textContent: name }), el('dd', { textContent: value })]));
  $('#revise-from').textContent = `from v${item.version}`;
  $('#headline').value = item.headline;
  renderTemplates('revise-template', current.brand.id, item.template);
  revisePicture.reset('keep');
}

const slugify = (text) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const brandForm = $('#brand-form');
const STEPS = ['Website', 'Design system', 'Identity', 'Style and template'];
const BLANK = { id: '', name: '', url: '', mark: 'text', accent: '#3867d6', dark: '#171617', light: '#f4f2ef', heading_font: 'host-grotesk', body_font: 'inter', radius: 28, illustration_style: null, default_template: 'split', logo: null, logo_dark: null, is_default: false };
const COLORS = ['accent', 'dark', 'light'];

function showBrands() {
  current = null;
  show('brands');
  $('#brand-grid').replaceChildren(...brands.map((brand) => {
    const dots = el('span', { className: 'dots' }, ...COLORS.map((name) => { const dot = el('i'); dot.style.background = brand[name]; return dot; }));
    return el('a', { className: 'tile', href: `#/brands/${brand.id}` }, image({ src: `/api/templates/${brand.default_template}/preview?v=${revision}&brand=${brand.id}` }),
      el('b', {}, brand.name, ...(brand.is_default ? [el('span', { className: 'badge', textContent: 'Default' })] : [])), el('small', {}, dots, brand.url || brand.id));
  }));
}

const setField = (name, value) => {
  brandForm.elements.namedItem(name).value = value;
  if (COLORS.includes(name)) $(`#b-${name}-hex`).value = value;
  if (name === 'radius') $('#b-radius-value').textContent = `${value}px`;
};

/** One form for both: all parts at once for an existing brand, one step at a time for a new one. */
function editBrand(id) {
  current = null;
  show('brand-editor');
  editing = id;
  found = null;
  step = id ? null : 0;
  reached = 0;
  const base = brands.find((brand) => brand.id === id) ?? BLANK;
  draft = { logo: base.logo, logo_dark: base.logo_dark };
  for (const name of ['name', 'id', 'url', ...COLORS, 'heading_font', 'body_font', 'radius', 'mark', 'default_template']) setField(name, base[name]);
  const fields = brandForm.elements;
  fields.namedItem('illustration_style').value = base.illustration_style ?? '';
  fields.namedItem('is_default').checked = base.is_default;
  fields.namedItem('is_default').disabled = base.is_default;
  fields.namedItem('id').disabled = Boolean(id);
  fields.namedItem('id').setCustomValidity('');
  idTouched = false;
  $('#brand-title').textContent = id ? base.name : 'Add brand';
  $('#brand-delete').hidden = !id || base.is_default;
  $('#import-title').textContent = id ? 'Update from website' : 'Start from a website';
  $('#import-note').textContent = id ? 'Name and logo are kept.' : '';
  $('#import-url').value = id ? base.url : '';
  for (const node of ['#b-logo', '#b-logo-dark']) $(node).value = '';
  for (const node of ['#import-error', '#import-result', '#brand-error']) $(node).textContent = '';
  renderFound();
  renderLogos();
  renderStep();
  previewBrand();
}

function renderStep() {
  for (const panel of brandForm.querySelectorAll('[data-step]')) panel.hidden = step !== null && Number(panel.dataset.step) !== step;
  $('#stepper').hidden = step === null;
  $('#stepper').replaceChildren(...STEPS.map((name, index) => {
    const button = el('button', { type: 'button', disabled: index > reached, onclick: () => goTo(index) }, el('i', { textContent: index + 1 }), name);
    if (index === step) button.setAttribute('aria-current', 'step');
    return el('li', {}, button);
  }));
  $('#step-back').hidden = !step;
  $('#step-next').textContent = step === null ? 'Save changes' : step === 0 ? (found ? 'Next' : 'Skip, enter manually') : step === STEPS.length - 1 ? 'Save brand' : 'Next';
  $('#step-next').classList.toggle('primary', step !== 0 || Boolean(found));
  $('#import').classList.toggle('primary', step === 0 && !found);
  $('#brand-previews').hidden = step === 0 && !found;
  $('#brand-editor .rail').hidden = $('#brand-previews').hidden;
}

/** Shows the first problem in a part of the form; hidden parts would fail without a message. */
function firstInvalid(from, to) {
  for (const panel of brandForm.querySelectorAll('[data-step]')) {
    const index = Number(panel.dataset.step);
    const bad = index >= from && index <= to && [...panel.querySelectorAll('input, textarea, select')].find((field) => !field.checkValidity());
    if (bad) return { index, bad };
  }
  return null;
}
function goTo(next) {
  const problem = next > step && firstInvalid(step, next - 1);
  step = problem ? problem.index : next;
  reached = Math.max(reached, step);
  renderStep();
  if (problem) problem.bad.reportValidity(); else { scrollTo(0, 0); brandForm.querySelector(`[data-step="${step}"] input:not(.file), [data-step="${step}"] textarea`)?.focus({ preventScroll: true }); }
}

const lightness = (hex) => { const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
const colorful = (hex) => { const parts = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)); return Math.max(...parts) - Math.min(...parts) > 40; };
function renderFound() {
  const colors = found?.found.colors ?? [];
  const suits = { accent: colorful, dark: (hex) => lightness(hex) < (colorful(hex) ? 0.1 : 0.25), light: (hex) => lightness(hex) > 0.88 };
  for (const name of COLORS) {
    $(`.swatches[data-for=b-${name}]`).replaceChildren(...colors.filter(suits[name]).map((hex) => {
      const button = el('button', { type: 'button', title: hex, ariaLabel: `Use ${hex}`, onclick: () => { setField(name, hex); previewBrand(); } });
      button.style.background = hex;
      return button;
    }));
  }
  for (const [node, font] of [['#b-heading-note', found?.found.heading_font], ['#b-body-note', found?.found.body_font]]) $(node).textContent = !font ? '' : font.exact ? `Matches ${font.site}` : `Closest match for ${font.site}`;
  const logos = found?.found.logos ?? [];
  $('#found-logos').hidden = !logos.length;
  $('#found-logos .logo-options').replaceChildren(...logos.map((item) => el('button', { type: 'button', className: item.logo ? 'on-light' : 'on-dark', title: item.source, onclick: () => { draft = { logo: item.logo, logo_dark: item.logo_dark }; renderLogos(); previewBrand(); } },
    el('img', { src: item.logo ?? item.logo_dark, alt: item.source }))));
}
function renderLogos() {
  for (const [selector, field] of [['#b-logo', 'logo'], ['#b-logo-dark', 'logo_dark']]) {
    const value = draft[field];
    $(`${selector}-image`).hidden = !value;
    if (value) $(`${selector}-image`).src = value; else $(`${selector}-image`).removeAttribute('src');
    $(`${selector}-empty`).hidden = Boolean(value);
    $(`${selector}-clear`).hidden = !value;
  }
}

const readBrand = () => {
  const value = (name) => brandForm.elements.namedItem(name).value.trim();
  return {
    ...Object.fromEntries(['name', 'url', ...COLORS, 'heading_font', 'body_font', 'mark', 'default_template'].map((name) => [name, value(name)])),
    radius: Number(value('radius')), illustration_style: value('illustration_style') || null, ...draft,
  };
};

let previewAbort = new AbortController();
/** One template at a time, so a newer change only waits for the render that is already running. */
async function previewBrand() {
  previewAbort.abort();
  const { signal } = previewAbort = new AbortController();
  const body = { ...readBrand() };
  body.name ||= 'Brand name';
  const holder = $('#brand-previews');
  if (!holder.children.length) holder.replaceChildren(...templates.map(() => el('img', { width: 1200, height: 630 })));
  // The brand's own template comes first, and large.
  const order = [...templates].sort((a, b) => Number(b.id === body.default_template) - Number(a.id === body.default_template));
  for (const [index, item] of order.entries()) {
    try {
      const response = await fetch(item.preview_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      if (signal.aborted) { URL.revokeObjectURL(url); return; }
      const target = holder.children[index];
      if (target.src) URL.revokeObjectURL(target.src);
      target.src = url;
      target.alt = `Preview ${item.name}`;
    } catch { return; } // replaced by a newer preview, or offline
  }
}

function route() {
  const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
  if (page === 'new') return showCreate(id);
  if (page === 'thumbnails') return showGallery();
  if (page === 'brands') {
    if (!id) return showBrands();
    if (id === 'new') return editBrand(null);
    if (brands.some((brand) => brand.id === id)) return editBrand(id);
    return location.replace('#/brands');
  }
  if (page === 'profile') return showProfile();
  if (page === 'integrations') return showIntegrations();
  if (page === 'settings') return showSettings();
  if (page === 't') {
    if (current?.id === Number(id) && !$('#detail').hidden) return;
    const item = thumbnails.find((entry) => entry.id === Number(id));
    if (item) return showDetail(item);
    return location.replace('#/thumbnails');
  }
  showHome();
}

function setAccount(value) {
  account = value;
  $('#account-email').textContent = $('#password-username').value = account.email;
}

async function start() {
  let fonts;
  try {
    let me;
    [templates, thumbnails, brands, fonts, me, settings] = await Promise.all(['/templates', '/thumbnails', '/brands', '/fonts', '/account', '/settings'].map((path) => api(path)));
    setAccount(me);
  } catch (error) {
    if (![401, 403].includes(error.status)) { await showLogin(); $('#login .error').textContent = error.message; }
    return;
  }
  $('#login').hidden = $('#setup').hidden = true;
  $('#shell').hidden = false;
  const options = (list) => list.map(({ id, name }) => el('option', { value: id, textContent: name }));
  $('#b-heading').replaceChildren(...options(fonts));
  $('#b-body').replaceChildren(...options(fonts));
  $('#b-template').replaceChildren(...options(templates));
  route();
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#login .error').textContent = '';
  const asked = !$('#login-code-row').hidden;
  try {
    const { code_required } = await api('/session', { method: 'POST', body: { email: $('#login-email').value, password: $('#login-password').value, ...(asked ? { code: $('#login-code').value } : {}) } });
    if (code_required) { askCode(true); return; }
    $('#login-form').reset();
    askCode(false);
    await start();
  } catch (error) { $('#login .error').textContent = error.message; $('#login-code').value = ''; }
});
$('#setup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('#setup .error');
  error.textContent = '';
  if ($('#setup-password').value !== $('#setup-repeat').value) { error.textContent = 'Passwords do not match'; return; }
  try {
    await api('/setup', { method: 'POST', body: { email: $('#setup-email').value, password: $('#setup-password').value } });
    $('#setup-form').reset();
    await start();
  } catch (failure) { error.textContent = failure.message; }
});

let totpSecret = null; // offered to the authenticator app, not saved yet
const PROFILE_FORMS = ['email-form', 'password-form', 'totp-form', 'totp-off'];

/** Everything closed and empty, as saved. */
function renderProfile() {
  for (const id of PROFILE_FORMS) { const form = $(`#${id}`); form.reset(); form.querySelector('.error').textContent = ''; form.hidden = id !== 'email-form'; }
  setAccount(account); // reset() cleared the hidden username
  totpSecret = null;
  $('#totp-qr').removeAttribute('src');
  $('#totp-secret').textContent = $('#totp-error').textContent = $('#sessions-error').textContent = '';
  $('#password-start').hidden = $('#totp-start').hidden = false;
  $('#totp-state').textContent = account.totp ? 'Enabled' : 'Disabled';
  $('#totp-open').textContent = account.totp ? 'Replace authenticator' : 'Enable';
  $('#totp-submit').textContent = account.totp ? 'Replace' : 'Enable';
  $('#totp-off-open').hidden = !account.totp;
  renderSessions();
}
function renderSessions() {
  $('#sessions').textContent = account.other_sessions ? `${account.other_sessions} other active ${account.other_sessions === 1 ? 'session' : 'sessions'}.` : 'No other active sessions.';
  $('#end-sessions').hidden = !account.other_sessions;
}
/** Swaps the button that opens a form for the form itself. */
function openForm(id) {
  $(id === 'password-form' ? '#password-start' : '#totp-start').hidden = true;
  $(`#${id}`).hidden = false;
  $(`#${id} input:not([hidden])`).focus();
}
for (const button of document.querySelectorAll('[data-open]')) button.addEventListener('click', () => openForm(button.dataset.open));
for (const button of document.querySelectorAll('#profile [data-cancel]')) button.addEventListener('click', renderProfile);

/** Saves one part of the profile, then shows the page again with a message. */
async function saveProfile(button, errorNode, message, action) {
  let done = false;
  await during(button, 'Saving…', errorNode, async () => { await action(); account = await api('/account'); done = true; });
  if (done) { renderProfile(); toast(message); } // after `during`, which puts the old button text back
}
function onSave(id, message, action) {
  $(`#${id}`).addEventListener('submit', (event) => {
    event.preventDefault();
    const errorNode = event.target.querySelector('.error');
    if (id === 'password-form' && $('#new-password').value !== $('#repeat-password').value) { errorNode.textContent = 'New passwords do not match'; return; }
    saveProfile(event.submitter ?? event.target.querySelector('button'), errorNode, message, action);
  });
}
onSave('email-form', 'Email changed', () => api('/account', { method: 'PATCH', body: { email: $('#new-email').value, password: $('#email-password').value } }));
onSave('password-form', 'Password changed', () => api('/account', { method: 'PATCH', body: { password: $('#old-password').value, new_password: $('#new-password').value } }));
onSave('totp-form', 'Authenticator saved', () => api('/account/totp', { method: 'PUT', body: { password: $('#totp-password').value, totp_secret: totpSecret, code: $('#totp-code').value } }));
onSave('totp-off', 'Authenticator disabled', () => api('/account/totp', { method: 'DELETE', body: { password: $('#totp-off-password').value } }));

$('#totp-open').addEventListener('click', async (event) => {
  await during(event.target, 'Preparing…', $('#totp-error'), async () => {
    const { totp_secret, qr } = await api('/account/totp/new', { method: 'POST' });
    totpSecret = totp_secret;
    $('#totp-qr').src = qr;
    $('#totp-secret').textContent = totp_secret.match(/.{4}/g).join(' ');
  });
  if (totpSecret) openForm('totp-form');
});
$('#end-sessions').addEventListener('click', async (event) => {
  if (!(await ask('Sign out all other sessions?', 'Sign out'))) return;
  saveProfile(event.target, $('#sessions-error'), 'Other sessions signed out', () => api('/account/sessions', { method: 'DELETE' }));
});
function showProfile() {
  current = null;
  show('profile');
  renderProfile();
  // Other devices may have signed in since the page was opened.
  api('/account').then(({ other_sessions }) => { account.other_sessions = other_sessions; renderSessions(); }).catch(() => {});
}

const PLATFORMS = {
  cloudflare: { name: 'Cloudflare', text: ['#cf-account', 'account_id'], secret: ['#cf-token', 'api_token'] },
};
function showSettings() {
  current = null;
  show('settings');
  for (const id of Object.keys(PLATFORMS)) renderPlatform(id);
}
function renderPlatform(id) {
  const { text, secret } = PLATFORMS[id];
  const saved = settings[id];
  const form = $(`#${id}-form`);
  form.querySelector('.error').textContent = '';
  form.querySelector('.badge').textContent = { dashboard: 'Connected', env: 'From server configuration' }[saved.source] ?? 'Not configured';
  form.querySelector('.badge').classList.toggle('good', saved.ready);
  form.querySelector('.remove').hidden = saved.source !== 'dashboard';
  $(text[0]).value = saved[text[1]];
  $(secret[0]).value = '';
  $(secret[0]).required = !saved[secret[1]];
  $(secret[0]).placeholder = saved[secret[1]] ? `Saved ${saved[secret[1]]}` : '';
}
for (const [id, { name, text, secret }] of Object.entries(PLATFORMS)) {
  const form = $(`#${id}-form`);
  const change = async (button, label, message, action) => {
    let done = false;
    await during(button, label, form.querySelector('.error'), async () => { settings = await action(); done = true; });
    if (done) { renderPlatform(id); toast(message); }
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const body = { [text[1]]: $(text[0]).value.trim(), ...($(secret[0]).value ? { [secret[1]]: $(secret[0]).value } : {}) };
    change(form.querySelector('.primary'), 'Verifying…', `${name} connected`, () => api(`/settings/${id}`, { method: 'PUT', body }));
  });
  form.querySelector('.remove').addEventListener('click', async (event) => {
    if (await ask(`Remove the ${name} key from the dashboard?`, 'Remove')) change(event.target, 'Removing…', `${name} key removed`, () => api(`/settings/${id}`, { method: 'DELETE' }));
  });
}

/** The clipboard API needs HTTPS or localhost; on plain http the old command still works. */
async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); } catch {
    const area = el('textarea', { value: text, className: 'file' });
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) { toast('Automatic copy failed, copy it manually'); return; }
  }
  toast(message);
}

function showIntegrations() {
  current = null;
  show('integrations');
  $('#key-form .error').textContent = $('#docs-error').textContent = '';
  $('#base-url').value = location.origin;
  loadKeys();
  loadDocs();
}

async function loadKeys() {
  try { renderKeys(await api('/keys')); } catch (error) { $('#key-form .error').textContent = error.message; }
}
function renderKeys(keys) {
  $('#key-list').replaceChildren(...keys.map((item) => {
    const remove = el('button', { type: 'button', className: 'quiet', textContent: 'Revoke', ariaLabel: `Revoke key ${item.name}` });
    remove.addEventListener('click', async () => {
      if (!(await ask(`Revoke key "${item.name}"? Apps using it lose access.`, 'Revoke'))) return;
      await during(remove, 'Revoking…', $('#key-form .error'), async () => {
        await api(`/keys/${item.id}`, { method: 'DELETE' });
        if ($('#key-new').dataset.id === item.id) { $('#key-new').hidden = true; $('#key-value').value = ''; }
        toast(`Key ${item.name} revoked`);
      });
      loadKeys();
    });
    const used = item.last_used_at ? `Last used ${moment.format(new Date(item.last_used_at))}` : 'Never used';
    return el('div', { className: 'key' }, el('span', {}, el('b', { textContent: item.name }), el('small', {}, el('code', { textContent: item.hint }), ` · ${used}`)), remove);
  }));
}
$('#key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  during(event.target.querySelector('button'), 'Creating…', $('#key-form .error'), async () => {
    const made = await api('/keys', { method: 'POST', body: { name: $('#key-name').value } });
    $('#key-form').reset();
    if ($('#integrations').hidden) return; // left the page meanwhile
    $('#key-new').dataset.id = made.id;
    $('#key-new-title').textContent = `Key ${made.name} created.`;
    $('#key-value').value = made.key;
    $('#key-new').hidden = false;
    await loadKeys();
  });
});
$('#key-copy').addEventListener('click', () => copy($('#key-value').value, 'API key copied'));
$('#base-copy').addEventListener('click', () => copy($('#base-url').value, 'Base URL copied'));

let docs = '';
async function loadDocs() {
  const ready = (on) => { $('#docs-copy').disabled = $('#docs-download').disabled = !on; };
  ready(Boolean(docs));
  try {
    const response = await fetch('/api/docs').catch(() => { throw new Error('Cannot reach the server'); });
    if (response.status === 401) return showLogin();
    if (!response.ok) throw new Error(`Failed to load the documentation: HTTP ${response.status}`);
    docs = await response.text();
    $('#docs').textContent = docs;
    ready(true);
  } catch (error) { $('#docs-error').textContent = error.message; }
}
$('#docs-copy').addEventListener('click', () => {
  copy(`Help me integrate the Thumbnail API below with my system. First ask which system I use and when a thumbnail should be created.\n\n---\n\n${docs}`, 'Copied');
});
$('#docs-download').addEventListener('click', () => {
  const link = el('a', { href: URL.createObjectURL(new Blob([docs], { type: 'text/markdown' })), download: 'thumbnail-api.md' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
});
for (const button of document.querySelectorAll('.logout')) button.addEventListener('click', async () => { await api('/session', { method: 'DELETE' }).catch(() => {}); location.reload(); });
$('#search').addEventListener('input', showGallery);
$('#search-form').addEventListener('submit', (event) => event.preventDefault());
$('#create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const errorNode = form.querySelector('.error');
  const template = form.elements['create-template'].value;
  const brand = $('#brand').value;
  const body = { title: $('#title').value.trim(), category: $('#category').value.trim(), summary: $('#summary').value.trim(), template, brand };
  if (!body.title) { errorNode.textContent = 'Enter a title first'; return; }
  const file = createPicture.file();
  if (createPicture.mode() === 'upload' && !file) { errorNode.textContent = 'Choose a picture to upload first'; return; }
  during(form.querySelector('button.primary'), 'Creating…', errorNode, async () => {
    showDetail(await api('/thumbnails', { method: 'POST', body: withPicture(body, file) }));
    location.hash = `#/t/${current.id}`;
  });
});

$('#revise-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const errorNode = form.querySelector('.error');
  const base = version();
  const comment = $('#comment').value.trim();
  const headline = $('#headline').value.trim();
  const template = form.elements['revise-template'].value;
  const body = { from: base.version, ...(comment ? { comment } : {}), ...(headline && headline !== base.headline ? { headline } : {}), ...(template !== base.template ? { template } : {}), ...(revisePicture.mode() === 'ai' ? { generate: true } : {}) };
  const file = revisePicture.file();
  if (revisePicture.mode() === 'upload' && !file) { errorNode.textContent = 'Choose a picture to upload first'; return; }
  if (Object.keys(body).length === 1 && !file) body.template = template; // nothing changed: render again, for a brand that was edited
  const id = current.id;
  during(form.querySelector('button.primary'), 'Creating new version…', errorNode, async () => {
    const result = await api(`/thumbnails/${id}/versions`, { method: 'POST', body: withPicture(body, file) });
    $('#comment').value = '';
    showDetail(result);
  });
});

/** Asks first. Returns whether the thumbnail is gone. */
async function removeThumbnail(id, button, label, errorNode) {
  if (!(await ask('Delete this thumbnail and all of its versions?', 'Delete'))) return false;
  let done = false;
  await during(button, label, errorNode, async () => {
    await api(`/thumbnails/${id}`, { method: 'DELETE' });
    thumbnails = thumbnails.filter((item) => item.id !== id);
    done = true;
  });
  if (done) toast('Thumbnail deleted');
  return done;
}
$('#delete').addEventListener('click', async (event) => {
  if (await removeThumbnail(current.id, event.target, 'Deleting…', $('#revise-form .error'))) location.hash = '#/thumbnails';
});

$('#brand').addEventListener('change', () => pickBrand());
$('#format').addEventListener('change', renderDownload);

let previewTimer;
const previewSoon = () => { clearTimeout(previewTimer); previewTimer = setTimeout(previewBrand, 300); };
let idTouched = false;
brandForm.addEventListener('input', ({ target }) => {
  if (target.id === 'b-id') idTouched = true;
  if (target.id === 'b-name' && !editing && !idTouched) $('#b-id').value = slugify(target.value);
  if (['b-id', 'b-name'].includes(target.id) && !editing) $('#b-id').setCustomValidity(brands.some((brand) => brand.id === $('#b-id').value) ? 'This ID is already used by another brand' : '');
  if (target.type === 'color') $(`#${target.id}-hex`).value = target.value;
  if (target.id.endsWith('-hex')) { if (!target.checkValidity()) return; $(`#${target.id.slice(0, -4)}`).value = target.value; }
  if (target.id === 'b-radius') $('#b-radius-value').textContent = `${target.value}px`;
  if (target.type !== 'file' && target.id !== 'import-url') previewSoon();
});
for (const [selector, field] of [['#b-logo', 'logo'], ['#b-logo-dark', 'logo_dark']]) {
  $(selector).addEventListener('change', ({ target }) => {
    const [file] = target.files;
    target.blur();
    if (!file) return;
    $('#brand-error').textContent = file.size > 2_000_000 ? 'Logo must be 2 MB or smaller' : '';
    if (file.size > 2_000_000) { target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { draft[field] = reader.result; renderLogos(); previewBrand(); };
    reader.readAsDataURL(file);
  });
  $(`${selector}-clear`).addEventListener('click', () => { draft[field] = null; $(selector).value = ''; renderLogos(); previewBrand(); });
}

function importSite() {
  const url = $('#import-url').value.trim();
  const errorNode = $('#import-error');
  if (!url) { errorNode.textContent = 'Enter a website URL first'; $('#import-url').focus(); return; }
  $('#import-result').textContent = '';
  const target = editing; const isNew = step !== null;
  let done = false;
  return during($('#import'), 'Reading the site…', errorNode, async () => {
    const result = await api('/brands/extract', { method: 'POST', body: { url } });
    if ($('#brand-editor').hidden || editing !== target) return; // left the page meanwhile
    found = result;
    const { design } = result;
    for (const name of [...COLORS, 'heading_font', 'body_font', 'radius']) if (design[name] !== undefined) setField(name, design[name]);
    if (isNew) {
      setField('name', design.name); setField('url', design.url); setField('id', slugify(design.name));
      $('#b-id').dispatchEvent(new Event('input', { bubbles: true })); idTouched = false;
      draft = { logo: design.logo, logo_dark: design.logo_dark };
    }
    const labels = { accent: 'accent color', dark: 'dark background', light: 'light background', heading_font: 'heading font', body_font: 'body font', radius: 'corner radius', ...(isNew ? { logo: 'logo' } : {}) };
    const missing = Object.entries(labels).filter(([name]) => design[name] == null && !(name === 'logo' && design.logo_dark)).map(([, label]) => label);
    $('#import-result').textContent = `Imported from ${design.url}.${missing.length ? ` Not found: ${missing.join(', ')}. ${isNew ? 'Default values are used instead' : 'Existing values are kept'}.` : ''}`;
    done = true;
  }).then(() => {
    if (!done) return;
    renderFound(); renderLogos(); previewBrand();
    if (isNew) goTo(1); else { renderStep(); toast('Design system imported'); }
    if (isNew) toast($('#import-result').textContent);
  });
}
$('#import').addEventListener('click', importSite);
$('#import-url').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); importSite(); } });
$('#step-back').addEventListener('click', () => goTo(step - 1));

brandForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (step !== null && step < STEPS.length - 1) { goTo(step + 1); return; }
  const problem = firstInvalid(0, STEPS.length);
  if (problem) { if (step !== null) { step = problem.index; renderStep(); } problem.bad.reportValidity(); return; }
  const isDefault = $('#b-default');
  const body = { ...readBrand(), ...(isDefault.disabled ? {} : { is_default: isDefault.checked }) };
  during($('#step-next'), 'Saving…', $('#brand-error'), async () => {
    const saved = editing ? await api(`/brands/${editing}`, { method: 'PATCH', body }) : await api('/brands', { method: 'POST', body: { ...body, id: $('#b-id').value.trim() } });
    brands = await api('/brands');
    revision += 1;
    location.hash = '#/brands';
    toast(`Brand ${saved.name} saved`);
  });
});
$('#brand-delete').addEventListener('click', async (event) => {
  const id = editing;
  if (!(await ask('Delete this brand? Existing thumbnails are kept.', 'Delete'))) return;
  during(event.target, 'Deleting…', $('#brand-error'), async () => { await api(`/brands/${id}`, { method: 'DELETE' }); brands = await api('/brands'); location.hash = '#/brands'; toast('Brand deleted'); });
});

window.addEventListener('hashchange', route);
start();

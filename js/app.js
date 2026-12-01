// Site wiring: loads the catalog, routes between the home screen, the store, product pages and
// the service pages, and keeps every add-to-cart control and the cart drawer in sync with the cart.

import * as Cart from './cart.js';
import { indexProducts, filterProducts, countByCategory, sortProducts } from './catalog.js';
import * as V from './views.js';
import * as P from './pages.js';
import { formatSar } from './money.js';
import { orderUrl } from './order.js';
import { FORMS, COURSES_TOPIC, readValues, validate, requestUrl, contactUrl } from './requests.js';
import { WHATSAPP_NUMBER, CONTACT_EMAIL, SOCIAL, BUSINESS } from './config.js';

const SITE_TITLE = 'صانع — متجر إلكترونيات IoT و STEAM';
const DEFAULT_FILTERS = { cat: 'all', type: 'all', query: '', sort: 'default' };

const $ = (selector, root = document) => root.querySelector(selector);
const main = $('#main');
const header = $('#site-header');
const drawer = $('#cart');
const pageChrome = [header, main, $('#site-footer'), $('#cart-bar')];

const state = {
  products: [],
  byId: new Map(),
  categories: [],
  catById: new Map(),
  types: [],
  cart: [],
  filters: { ...DEFAULT_FILTERS },
  keepQuery: false,
  route: null,
  listScroll: { cat: null, y: 0 },
};

const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
})();

const qtyOf = (id) => Cart.qtyOf(state.cart, id);
const catName = (id) => state.catById.get(id).name;

init();

async function init() {
  try {
    const res = await fetch('data/products.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.categories = data.categories;
    state.catById = new Map(data.categories.map((c) => [c.id, c]));
    state.types = data.types;
    const catNames = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));
    state.products = indexProducts(data.products, catNames);
    for (const product of state.products) {
      state.byId.set(product.id, product);
      for (const oldId of product.formerIds ?? []) state.byId.set(oldId, product);
    }
  } catch (err) {
    console.error('Catalog failed to load', err);
    main.innerHTML = V.loadErrorHTML();
    return;
  }
  state.cart = Cart.load(storage, state.byId);
  $('#main-nav').innerHTML = P.NAV.map((n) => `<a href="${n.href}" data-nav="${n.id}">${n.label}</a>`).join('');
  $('#footer-nav').innerHTML = P.NAV.map((n) => `<a href="${n.href}">${n.label}</a>`).join('');
  if (CONTACT_EMAIL) {
    $('#footer-contact').innerHTML = `<a href="mailto:${V.esc(CONTACT_EMAIL)}" dir="ltr">${V.esc(CONTACT_EMAIL)}</a>`;
  }
  $('#footer-social').innerHTML = P.socialHTML(SOCIAL);
  $('#footer-legal').innerHTML = P.legalHTML(BUSINESS);
  bindEvents();
  renderCart();
  onRoute();
}

/* ---------- Routing ---------- */

function parseRoute() {
  const [kind, value] = location.hash.replace(/^#\/?/, '').split('/');
  if (kind === 'p' && value) {
    const requested = Number(value);
    const id = state.byId.get(requested)?.id ?? requested;
    if (id !== requested) history.replaceState(null, '', `#/p/${id}`);
    return { name: 'product', id, nav: 'store' };
  }
  if (kind === 'c' && state.catById.has(value)) return { name: 'list', cat: value, nav: 'store' };
  if (kind === 'store') return { name: 'list', cat: 'all', nav: 'store' };
  if (FORMS[kind]) return { name: 'request', kind, preset: value, nav: kind };
  return { name: 'home', nav: 'home' };
}

function onRoute() {
  const prev = state.route;
  const route = parseRoute();
  if (prev?.name === 'list' && route.name !== 'list') {
    state.listScroll = { cat: prev.cat, y: window.scrollY };
  }
  state.route = route;
  stopCarousel();
  closeCart({ restoreFocus: false });
  closeMenu();
  for (const link of document.querySelectorAll('#main-nav [data-nav]')) {
    if (link.dataset.nav === route.nav) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  if (route.name === 'list') {
    showList(prev, route);
    return;
  }
  if (route.name === 'product') renderProduct(route.id);
  else if (route.name === 'request') renderRequest(route);
  else renderHome();
  window.scrollTo(0, 0);
}

/* ---------- Home and service pages ---------- */

function renderHome() {
  main.innerHTML = P.homeHTML({
    categories: state.categories,
    total: state.products.length,
    contactLink: contactUrl(WHATSAPP_NUMBER),
    email: CONTACT_EMAIL,
    social: SOCIAL,
  });
  document.title = SITE_TITLE;
  setupCarousel();
}

/* ---------- Home banner slider ---------- */

const SLIDE_INTERVAL_MS = 5000;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const carousel = { root: null, index: 0, timer: 0, userPaused: false, hovered: false, focused: false, dragX: null, dragged: false };

function setupCarousel() {
  const root = $('#banner-carousel');
  carousel.root = root;
  if (!root) return;
  carousel.index = 0;
  carousel.hovered = false;
  carousel.focused = false;
  // People who ask their device for less motion get a still banner they can page through themselves.
  carousel.userPaused = reducedMotion.matches;
  showSlide(0);
  updateToggle();

  root.addEventListener('mouseenter', () => { carousel.hovered = true; schedule(); });
  root.addEventListener('mouseleave', () => { carousel.hovered = false; schedule(); });
  root.addEventListener('focusin', () => { carousel.focused = true; schedule(); });
  root.addEventListener('focusout', (e) => {
    if (!root.contains(e.relatedTarget)) { carousel.focused = false; schedule(); }
  });

  // Swipe on touch screens. In right-to-left the next banner sits to the left, so a rightward swipe moves forward.
  const viewport = $('.carousel-viewport', root);
  viewport.addEventListener('pointerdown', (e) => { carousel.dragX = e.clientX; carousel.dragged = false; });
  viewport.addEventListener('pointerup', (e) => {
    if (carousel.dragX === null) return;
    const dx = e.clientX - carousel.dragX;
    carousel.dragX = null;
    if (Math.abs(dx) < 40) return;
    carousel.dragged = true;
    showSlide(carousel.index + (dx > 0 ? 1 : -1));
    schedule();
  });
  viewport.addEventListener('pointercancel', () => { carousel.dragX = null; });
  // A swipe must not also open the banner's link.
  viewport.addEventListener('click', (e) => {
    if (carousel.dragged) { e.preventDefault(); carousel.dragged = false; }
  }, true);

  schedule();
}

function showSlide(i) {
  const root = carousel.root;
  const slides = root.querySelectorAll('.carousel-slide');
  const n = slides.length;
  carousel.index = ((i % n) + n) % n;
  // The track runs right-to-left, so moving it right brings the next banner into view.
  $('#carousel-track').style.transform = `translateX(${carousel.index * 100}%)`;
  slides.forEach((slide, k) => { slide.inert = k !== carousel.index; });
  root.querySelectorAll('[data-carousel-dot]').forEach((dot, k) => {
    if (k === carousel.index) dot.setAttribute('aria-current', 'true');
    else dot.removeAttribute('aria-current');
  });
}

function schedule() {
  clearInterval(carousel.timer);
  if (!carousel.root?.isConnected) return;
  if (carousel.userPaused || carousel.hovered || carousel.focused) return;
  carousel.timer = setInterval(() => showSlide(carousel.index + 1), SLIDE_INTERVAL_MS);
}

function stopCarousel() {
  clearInterval(carousel.timer);
  carousel.root = null;
}

function updateToggle() {
  const toggle = $('[data-carousel="toggle"]', carousel.root);
  toggle.setAttribute('aria-label', carousel.userPaused ? 'تشغيل التمرير التلقائي' : 'إيقاف التمرير التلقائي');
  toggle.innerHTML = V.icon(carousel.userPaused ? 'play' : 'pause');
}

/** Pause or resume the partners logo strip. */
function toggleMarquee(button) {
  const paused = $('#partners-marquee').classList.toggle('is-paused');
  button.setAttribute('aria-label', paused ? 'تشغيل حركة الشعارات' : 'إيقاف حركة الشعارات');
  button.innerHTML = V.icon(paused ? 'play' : 'pause');
}

function carouselControl(el) {
  if (!carousel.root) return;
  if ('carouselDot' in el.dataset) showSlide(Number(el.dataset.carouselDot));
  else if (el.dataset.carousel === 'next') showSlide(carousel.index + 1);
  else if (el.dataset.carousel === 'prev') showSlide(carousel.index - 1);
  else if (el.dataset.carousel === 'toggle') {
    carousel.userPaused = !carousel.userPaused;
    updateToggle();
  }
  schedule();
}

function renderRequest(route) {
  const presets = route.kind === 'consult' && route.preset === 'courses' ? { topic: COURSES_TOPIC } : {};
  main.innerHTML = P.requestPageHTML(route.kind, { enabled: Boolean(contactUrl(WHATSAPP_NUMBER)), presets });
  document.title = `${FORMS[route.kind].title} — صانع`;
}

function setFieldError(form, name, message) {
  const wrap = $(`[data-field="${name}"]`, form);
  if (!wrap) return;
  const error = $('.field-error', wrap);
  const control = $('input, select, textarea', wrap);
  error.textContent = message ?? '';
  error.hidden = !message;
  if (message) control.setAttribute('aria-invalid', 'true');
  else control.removeAttribute('aria-invalid');
}

/** Validate a service form and, if it is complete, open WhatsApp with the request typed in. */
function submitRequest(form) {
  const kind = form.dataset.request;
  const raw = Object.fromEntries(new FormData(form));
  const errors = validate(kind, readValues(kind, raw));
  for (const field of FORMS[kind].fields) setFieldError(form, field.name, errors[field.name]);

  const status = $('.form-status', form);
  const firstBad = FORMS[kind].fields.find((f) => errors[f.name]);
  if (firstBad) {
    status.textContent = 'راجع الحقول المشار إليها ثم أعد الإرسال.';
    $(`[data-field="${firstBad.name}"] :is(input, select, textarea)`, form).focus();
    return;
  }
  const url = requestUrl(WHATSAPP_NUMBER, kind, raw);
  if (!url) {
    status.textContent = 'الإرسال عبر واتساب غير مفعّل بعد.';
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.click();
  status.textContent = 'فُتح واتساب برسالة جاهزة — اضغط «إرسال» هناك لإتمام طلبك.';
}

/* ---------- Store list ---------- */

function showList(prev, route) {
  state.filters.cat = route.cat;
  if (prev?.name === 'list') {
    updateList();
    // Bring the top of the list just under the pinned header and search bar.
    const listTop = $('#list-view .listing').offsetTop - header.offsetHeight - $('#store-bar').offsetHeight;
    if (window.scrollY > listTop) window.scrollTo(0, listTop);
    return;
  }
  // Arriving from another section starts a fresh search, unless the home search sent us here
  // or we are coming back from a product page.
  if (prev?.name !== 'product' && !state.keepQuery) state.filters.query = '';
  state.keepQuery = false;
  main.innerHTML = V.storeShellHTML({ types: state.types, filters: state.filters });
  updateList();
  const back = prev?.name === 'product' && state.listScroll.cat === route.cat;
  window.scrollTo(0, back ? state.listScroll.y : 0);
}

function updateList() {
  const f = state.filters;
  const query = f.query.trim();
  const list = sortProducts(filterProducts(state.products, f), f.sort);

  const chips = $('#chips');
  const chipScroll = chips.scrollLeft;
  chips.innerHTML = V.chipsHTML(state.categories, countByCategory(state.products, f), f.cat);
  chips.scrollLeft = chipScroll;
  $('.chip.is-active', chips)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  $('#list-title').textContent = query ? `نتائج البحث عن «${query}»` : f.cat === 'all' ? 'كل المنتجات' : catName(f.cat);
  $('#list-count').textContent = V.countLabel(list.length);
  $('#grid').innerHTML = list.map((p) => V.cardHTML(p, qtyOf(p.id), catName(p.cat))).join('');

  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.innerHTML = list.length ? '' : V.emptyListHTML(query);

  document.title = f.cat === 'all' ? 'المتجر — صانع' : `${catName(f.cat)} — صانع`;
}

function resetFilters() {
  state.filters = { ...DEFAULT_FILTERS };
  if (state.route.name === 'list' && state.route.cat === 'all') {
    $('#q').value = '';
    $('#filter-type').value = 'all';
    $('#sort').value = 'default';
    updateList();
  } else {
    location.hash = '#/store';
  }
}

/* ---------- Product page ---------- */

function renderProduct(id) {
  const product = state.byId.get(id);
  if (!product) {
    main.innerHTML = V.notFoundHTML();
    document.title = SITE_TITLE;
    return;
  }
  const siblings = state.products.filter((p) => p.cat === product.cat);
  const at = siblings.indexOf(product);
  const related = [];
  for (let i = 1; i < siblings.length && related.length < 4; i += 1) {
    related.push(siblings[(at + i) % siblings.length]);
  }
  main.innerHTML = V.detailHTML({
    product,
    qty: qtyOf(id),
    category: state.catById.get(product.cat),
    related,
    qtyOf,
  });
  document.title = `${product.name} — صانع`;
}

function showGalleryImage(button) {
  const product = state.byId.get(state.route.id);
  const image = product?.images[Number(button.dataset.thumb)];
  if (!image) return;
  $('.gallery-main').innerHTML = V.productPhoto(image, 'l', product.name);
  for (const thumb of document.querySelectorAll('.thumb')) {
    if (thumb === button) thumb.setAttribute('aria-current', 'true');
    else thumb.removeAttribute('aria-current');
  }
}

/* ---------- Cart ---------- */

function commit(cart) {
  state.cart = cart;
  Cart.save(storage, cart);
  for (const slot of document.querySelectorAll('[data-action-for]')) {
    const product = state.byId.get(Number(slot.dataset.actionFor));
    slot.innerHTML = V.actionHTML(product, qtyOf(product.id), slot.dataset.variant);
  }
  renderCart();
}

function renderCart() {
  const lines = Cart.lines(state.cart, state.byId);
  const totals = Cart.totals(state.cart, state.byId);

  $('#cart-title').textContent = totals.lines ? `سلة المشتريات (${totals.units})` : 'سلة المشتريات';
  $('#cart-body').innerHTML = V.cartBodyHTML(lines);
  $('#cart-foot').innerHTML = V.cartFootHTML(totals, orderUrl(WHATSAPP_NUMBER, lines, totals));

  const badge = $('#cart-count');
  badge.hidden = totals.units === 0;
  badge.textContent = totals.units;
  $('#cart-count-sr').textContent = totals.units ? `، ${V.unitsLabel(totals.units)} في السلة` : '، فارغة';

  const bar = $('#cart-bar');
  bar.hidden = totals.units === 0;
  $('#cart-bar-count').textContent = `عرض السلة · ${V.unitsLabel(totals.units)}`;
  $('#cart-bar-total').textContent = formatSar(totals.total);
  document.body.classList.toggle('has-cart', totals.units > 0);
}

/** Change a quantity, then put keyboard focus back on the equivalent control after re-rendering. */
function changeQty(button, kind, id, delta) {
  const product = state.byId.get(id);
  if (!product) return;
  const slot = button.closest('[data-action-for]');
  const inDrawer = drawer.contains(button);

  const result =
    kind === 'remove' ? { cart: Cart.remove(state.cart, id), qty: 0, capped: false } : Cart.add(state.cart, product, delta);
  commit(result.cart);

  if (delta > 0 && result.qty === product.stock) {
    const message = result.capped ? 'لا يمكن زيادة الكمية' : 'أُضيفت آخر قطعة متاحة إلى السلة';
    toast(`${message}. الحد المتاح: ${V.unitsLabel(product.stock)}.`);
  } else if (kind === 'add') toast('أُضيف إلى السلة');

  const scope = slot ?? (inDrawer ? $(`.line[data-line="${id}"]`, drawer) : null);
  const target =
    scope &&
    ($(`[data-${kind}]:not([disabled])`, scope) ??
      $('[data-inc]:not([disabled])', scope) ??
      $('button:not([disabled])', scope));
  (target ?? (inDrawer ? $('[data-close-cart]', drawer) : null))?.focus({ preventScroll: true });
}

let clearArmTimer = 0;
function clearCart(button) {
  if (button.dataset.armed) {
    clearTimeout(clearArmTimer);
    commit([]);
    $('[data-close-cart]', drawer).focus();
    return;
  }
  button.dataset.armed = 'true';
  button.textContent = 'اضغط مرة أخرى للتأكيد';
  clearArmTimer = setTimeout(() => {
    delete button.dataset.armed;
    button.textContent = 'إفراغ السلة';
  }, 3500);
}

let lastFocus = null;
function openCart(opener) {
  if (document.body.classList.contains('cart-open')) return;
  closeMenu();
  lastFocus = opener ?? document.activeElement;
  document.body.classList.add('cart-open');
  drawer.inert = false;
  for (const el of pageChrome) el.inert = true;
  $('[data-close-cart]', drawer).focus();
}

function closeCart({ restoreFocus = true } = {}) {
  if (!document.body.classList.contains('cart-open')) return;
  document.body.classList.remove('cart-open');
  drawer.inert = true;
  for (const el of pageChrome) el.inert = false;
  if (restoreFocus && lastFocus?.isConnected) lastFocus.focus();
  lastFocus = null;
}

/* ---------- Main menu (collapses behind a button on small screens) ---------- */

function setMenu(open) {
  header.classList.toggle('nav-open', open);
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
}
const closeMenu = () => setMenu(false);

let toastTimer = 0;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2200);
}

/* ---------- Events ---------- */

function bindEvents() {
  window.addEventListener('hashchange', onRoute);

  document.addEventListener('click', (event) => {
    if (header.classList.contains('nav-open') && !event.target.closest('#main-nav, #menu-toggle')) closeMenu();

    const el = event.target.closest(
      '[data-add],[data-inc],[data-dec],[data-remove],[data-open-cart],[data-close-cart],[data-clear-cart],[data-thumb],[data-reset-filters],[data-carousel],[data-carousel-dot],[data-marquee-toggle],#menu-toggle,#main-nav a',
    );
    if (!el) return;
    const d = el.dataset;
    if ('marqueeToggle' in d) toggleMarquee(el);
    else if ('carousel' in d || 'carouselDot' in d) carouselControl(el);
    else if (el.id === 'menu-toggle') setMenu(!header.classList.contains('nav-open'));
    else if (el.closest('#main-nav')) closeMenu();
    else if (d.add) changeQty(el, 'add', Number(d.add), 1);
    else if (d.inc) changeQty(el, 'inc', Number(d.inc), 1);
    else if (d.dec) changeQty(el, 'dec', Number(d.dec), -1);
    else if (d.remove) changeQty(el, 'remove', Number(d.remove), 0);
    else if ('openCart' in d) openCart(el);
    else if ('closeCart' in d) closeCart();
    else if ('clearCart' in d) clearCart(el);
    else if ('thumb' in d) showGalleryImage(el);
    else if ('resetFilters' in d) resetFilters();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (header.classList.contains('nav-open')) {
      closeMenu();
      $('#menu-toggle').focus();
    } else {
      closeCart();
    }
  });

  document.addEventListener('change', (event) => {
    if (event.target.id === 'filter-type') state.filters.type = event.target.value;
    else if (event.target.id === 'sort') state.filters.sort = event.target.value;
    else return;
    updateList();
  });

  let searchTimer = 0;
  document.addEventListener('input', (event) => {
    const target = event.target;
    const form = target.closest('.request-form');
    if (form && target.name) setFieldError(form, target.name, '');
    if (target.id !== 'q') return;

    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.query = target.value;
      if (state.route.name !== 'list') return;
      // A search looks across the whole catalog, so it always runs from the "all products" list.
      if (state.route.cat !== 'all' && target.value.trim()) location.hash = '#/store';
      else updateList();
    }, 160);
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (form.id === 'search-form') {
      event.preventDefault();
      $('#q').blur();
    } else if (form.id === 'home-search') {
      event.preventDefault();
      state.filters = { ...DEFAULT_FILTERS, query: new FormData(form).get('q').trim() };
      state.keepQuery = true;
      location.hash = '#/store';
    } else if (form.dataset.request) {
      event.preventDefault();
      submitRequest(form);
    }
  });
}

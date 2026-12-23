'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src/js/google-places.js'), 'utf8');
const IDS = ['lead_address_address_visible', 'lead_address_address', 'lead_address_city', 'lead_address_state', 'lead_address_zip'];
const wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

function element(document) {
  const listeners = {};
  const classes = new Set();
  const node = {
    value: '', disabled: false, hidden: false, events: [], children: [], attributes: {}, dataset: {}, style: {},
    offsetTop: 0, offsetHeight: 0, offsetLeft: 0, offsetWidth: 0, nextSibling: null,
    classList: { add: function (n) { classes.add(n); }, toggle: function (n, on) { on ? classes.add(n) : classes.delete(n); } },
    setAttribute: function (n, v) { node.attributes[n] = v; },
    removeAttribute: function (n) { delete node.attributes[n]; },
    appendChild: function (child) { node.children.push(child); },
    insertBefore: function (child) { node.children.push(child); },
    addEventListener: function (n, cb) { (listeners[n] || (listeners[n] = [])).push(cb); },
    dispatchEvent: function (event) { node.events.push(event.type); (listeners[event.type] || []).forEach(function (cb) { cb(event); }); },
    focus: function () { document.activeElement = node; },
    blur: function () { if (document.activeElement === node) { document.activeElement = null; node.dispatchEvent({ type: 'blur' }); } }
  };
  let text = '';
  Object.defineProperty(node, 'textContent', { get: function () { return text; }, set: function (v) { text = v; node.children = []; } });
  return node;
}

function components(number, route, city, state, zip, cityType) {
  return [
    number && { longText: number, shortText: number, types: ['street_number'] },
    route && { longText: route, shortText: route, types: ['route'] },
    city && { longText: city, shortText: city, types: [cityType || 'locality'] },
    state && { longText: 'State name', shortText: state, types: ['administrative_area_level_1'] },
    zip && { longText: zip, shortText: zip, types: ['postal_code'] }
  ].filter(Boolean);
}

function setup(options) {
  options = options || {};
  const documentEvents = [];
  const appended = [];
  const requests = [];
  const document = {
    activeElement: null,
    head: { appendChild: function (node) { appended.push(node); } },
    createElement: function () { return element(document); },
    getElementById: function (id) { return fields[id] || null; },
    dispatchEvent: function (event) { documentEvents.push(event); }
  };
  const fields = {};
  IDS.forEach(function (id) { fields[id] = element(document); });
  const input = fields.lead_address_address_visible;
  input.parentNode = element(document);
  // Mirrors function2.js, which copies typed text to the submitted field.
  input.addEventListener('input', function () { fields.lead_address_address.value = input.value; });
  const places = {
    AutocompleteSessionToken: function () {},
    AutocompleteSuggestion: {
      fetchAutocompleteSuggestions: async function (request) {
        requests.push(request);
        if (options.fail) throw new Error('rejected');
        if (options.delay) await wait(options.delay);
        return { suggestions: [0, 1].map(function (n) {
          return { placePrediction: {
            mainText: 'Result ' + n, secondaryText: 'City', text: 'Result ' + n + ', City',
            toPlace: function () {
              return { fetchFields: async function (wanted) {
                assert.deepStrictEqual(Array.from(wanted.fields), ['addressComponents']);
                if (options.detailsDelay) await wait(options.detailsDelay);
                if (options.detailsFail) throw new Error('details');
                this.addressComponents = options.components;
              } };
            }
          } };
        }) };
      }
    }
  };
  const context = vm.createContext({
    document, console, encodeURIComponent, setTimeout, clearTimeout,
    Event: function (type) { this.type = type; },
    CustomEvent: function (type, init) { this.type = type; this.detail = init.detail; }
  });
  context.window = context;
  context.UMA_RUNTIME_CONFIG = { googleMapsBrowserKey: options.key === undefined ? 'unit-key-value' : options.key };
  if (!options.notLoaded) context.google = { maps: { places } };
  vm.runInContext(source, context);
  return {
    context, fields, input, documentEvents, appended, requests, places,
    list: function () { return input.parentNode.children[0]; },
    type: async function (text) { input.focus(); input.value = text; input.dispatchEvent({ type: 'input' }); await wait(290); },
    key: function (name) { let stopped = false; input.dispatchEvent({ type: 'keydown', key: name, preventDefault: function () { stopped = true; } }); return stopped; },
    values: function () { return IDS.map(function (id) { return fields[id].value; }); },
    unlocked: function () { return IDS.every(function (id) { return fields[id].disabled === false; }); }
  };
}

(async function () {
  for (const mode of ['click', 'keyboard']) {
    const test = setup({ components: components('350', '5th Avenue', 'New York', 'NY', '10118') });
    await test.type('350 Fifth');
    assert.strictEqual(test.requests.length, 1);
    assert.deepStrictEqual(Array.from(test.requests[0].includedRegionCodes), ['us'], 'Suggestions must be U.S. only');
    assert.strictEqual(test.list().hidden, false, 'Suggestions did not open');
    assert.strictEqual(test.list().children.length, 3, 'Expected two suggestions and the Google Maps attribution');
    assert.strictEqual(test.list().children[2].textContent, 'Google Maps');
    if (mode === 'click') test.list().children[0].dispatchEvent({ type: 'click' });
    else { assert(test.key('ArrowDown')); assert(test.key('Enter'), 'Enter must not submit the form'); }
    await wait(300);
    assert.deepStrictEqual(test.values(), ['350 5th Avenue', '350 5th Avenue', 'New York', 'NY', '10118'], mode + ' selection failed');
    IDS.forEach(function (id) { assert.deepStrictEqual(test.fields[id].events.filter(function (n) { return n !== 'blur' && n !== 'keydown'; }).slice(-2), ['input', 'change']); });
    assert.strictEqual(test.list().hidden, true, mode + ' did not close suggestions');
    assert.strictEqual(test.requests.length, 1, 'Filling the fields triggered another Google request');
  }

  const manual = setup({ key: '', notLoaded: true });
  await manual.type('12 Manual Road');
  assert.strictEqual(manual.appended.length, 0, 'Missing key must remain manual-only');
  assert.strictEqual(manual.fields.lead_address_address.value, '12 Manual Road');

  const loading = setup({ notLoaded: true });
  assert.strictEqual(loading.appended.length, 1, 'Google script was not requested');
  loading.appended[0].dispatchEvent({ type: 'error' });
  await loading.type('12 Manual Road');
  assert(loading.unlocked() && loading.fields.lead_address_address.value === '12 Manual Road', 'Blocked script affected manual entry');

  const late = setup({ notLoaded: true });
  late.context.google = { maps: { places: late.places } };
  late.context.__umaGooglePlacesReady();
  late.context.UMA_GOOGLE_PLACES.initializePlaces();
  await late.type('350 Fifth');
  assert.strictEqual(late.requests.length, 1, 'Repeated initialization duplicated listeners');

  const oldLibrary = setup({ notLoaded: true });
  oldLibrary.context.google = { maps: { places: {} } };
  assert.strictEqual(oldLibrary.context.UMA_GOOGLE_PLACES.initializePlaces(), false);

  const rejected = setup();
  await rejected.type('44 Man');
  rejected.context.gm_authFailure();
  assert.strictEqual(rejected.list().hidden, true);
  await rejected.type('44 Manual Street');
  assert.strictEqual(rejected.requests.length, 1, 'Requests continued after Google rejected the key');
  assert(rejected.unlocked() && rejected.fields.lead_address_address.value === '44 Manual Street', 'Rejected key affected manual entry');

  const failing = setup({ fail: true });
  for (const text of ['44 M', '44 Ma', '44 Man', '44 Manu', '44 Manual Street']) await failing.type(text);
  assert.strictEqual(failing.requests.length, 3, 'Repeated failures must stop requests');
  assert(failing.unlocked() && failing.fields.lead_address_address.value === '44 Manual Street', 'Failed requests affected manual entry');

  const incomplete = setup({ components: components('500', 'Example Avenue', '', 'FL', '33602') });
  await incomplete.type('500 Example');
  incomplete.list().children[0].dispatchEvent({ type: 'click' });
  await wait(10);
  assert.strictEqual(incomplete.fields.lead_address_city.value, '', 'Incomplete result invented a city');
  assert.strictEqual(incomplete.context.document.activeElement, incomplete.fields.lead_address_city, 'Missing city was not focused');

  const town = setup({ components: components('1', 'Main Street', 'Doylestown', 'PA', '18901', 'postal_town') });
  await town.type('1 Main');
  town.list().children[0].dispatchEvent({ type: 'click' });
  await wait(10);
  assert.strictEqual(town.fields.lead_address_city.value, 'Doylestown');

  const details = setup({ detailsFail: true });
  await details.type('9 Typed Road');
  details.list().children[0].dispatchEvent({ type: 'click' });
  await wait(10);
  assert.strictEqual(details.fields.lead_address_address.value, '9 Typed Road', 'Failed details erased typed address');

  const typing = setup({ detailsDelay: 100, components: components('1', 'Main Street', 'Tampa', 'FL', '33602') });
  await typing.type('1 Main');
  typing.list().children[0].dispatchEvent({ type: 'click' });
  await typing.type('77 Other Road');
  assert.strictEqual(typing.input.value, '77 Other Road', 'Late details overwrote newer typing');

  const stale = setup({ delay: 60 });
  await stale.type('350 F');
  stale.input.blur();
  await wait(100);
  assert.strictEqual(stale.list().hidden, true, 'Suggestions opened after leaving the field');

  console.log('Google address click, keyboard, fallback, rejected-key, and late-response regressions passed.');
})().catch(function (error) { console.error(error); process.exit(1); });

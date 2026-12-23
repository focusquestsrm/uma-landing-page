(function () {
  'use strict';

  const input = document.getElementById('lead_address_address_visible');
  if (!input) return;

  const MIN_CHARACTERS = 3;
  const DELAY_MS = 250;
  const MAX_FAILURES = 3;
  const LIST_ID = 'uma-address-suggestions';
  const state = {
    ready: false,
    stopped: false,
    scriptRequested: false,
    publishing: false,
    timer: null,
    requestNumber: 0,
    failures: 0,
    token: null,
    predictions: [],
    activeIndex: -1,
    list: null
  };

  function dispatch(name, detail) {
    if (typeof document.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
    document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
  }

  function publishValue(field, value) {
    if (!field) return;
    state.publishing = true;
    try {
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    } finally {
      state.publishing = false;
    }
  }

  function setValue(id, value) {
    const field = document.getElementById(id);
    if (!field || !value) return false;
    publishValue(field, value);
    return true;
  }

  function componentValue(components, type, shortName) {
    const component = components.find(function (entry) { return entry.types && entry.types.includes(type); });
    return component ? String((shortName ? component.shortText : component.longText) || '') : '';
  }

  function cityValue(components) {
    return componentValue(components, 'locality', false) ||
      componentValue(components, 'postal_town', false) ||
      componentValue(components, 'sublocality_level_1', false) ||
      componentValue(components, 'administrative_area_level_2', false);
  }

  function hideList() {
    state.predictions = [];
    state.activeIndex = -1;
    if (state.list) {
      state.list.textContent = '';
      state.list.hidden = true;
    }
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  // Cancels anything pending so a late response cannot reopen the list.
  function closeSuggestions() {
    clearTimeout(state.timer);
    state.requestNumber += 1;
    hideList();
  }

  // Suggestions are optional. Stopping them never touches the visitor's text or the field itself.
  function stopSuggestions() {
    if (state.stopped) return;
    state.stopped = true;
    closeSuggestions();
    dispatch('uma:address-unavailable');
  }

  function focusMissing(id) {
    const field = document.getElementById(id);
    if (field && typeof field.focus === 'function') field.focus();
  }

  function applyAddress(components) {
    const streetNumber = componentValue(components, 'street_number', false);
    const route = componentValue(components, 'route', false);
    const missing = [];

    if (streetNumber && route) {
      setValue('lead_address_address_visible', streetNumber + ' ' + route);
      setValue('lead_address_address', streetNumber + ' ' + route);
    } else {
      setValue('lead_address_address', String(input.value || '').trim());
      missing.push('lead_address_address_visible');
    }
    if (!setValue('lead_address_city', cityValue(components))) missing.push('lead_address_city');
    if (!setValue('lead_address_state', componentValue(components, 'administrative_area_level_1', true))) missing.push('lead_address_state');
    if (!setValue('lead_address_zip', componentValue(components, 'postal_code', false))) missing.push('lead_address_zip');

    dispatch('uma:address-populated', { missing: missing.slice() });
    if (missing.length) focusMissing(missing[0]);
    else if (typeof input.blur === 'function') input.blur();
  }

  async function selectPrediction(index) {
    const prediction = state.predictions[index];
    if (!prediction) return;
    closeSuggestions();
    const selection = state.requestNumber;
    state.token = null;
    try {
      const place = prediction.toPlace();
      await place.fetchFields({ fields: ['addressComponents'] });
      // The visitor kept typing while details loaded; keep what they typed.
      if (selection !== state.requestNumber) return;
      const components = Array.isArray(place.addressComponents) ? place.addressComponents : [];
      if (!components.length) throw new Error('No address details');
      applyAddress(components);
    } catch (error) {
      if (selection !== state.requestNumber) return;
      setValue('lead_address_address', String(input.value || '').trim());
      dispatch('uma:address-incomplete', { missing: ['lead_address_city', 'lead_address_state', 'lead_address_zip'] });
      focusMissing('lead_address_city');
    }
  }

  function setActive(index) {
    const count = state.predictions.length;
    if (!count) return;
    state.activeIndex = (index + count) % count;
    Array.from(state.list.children).forEach(function (row, position) {
      if (position >= count) return;
      const active = position === state.activeIndex;
      row.setAttribute('aria-selected', active ? 'true' : 'false');
      row.classList.toggle('is-active', active);
      if (active && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    });
    input.setAttribute('aria-activedescendant', LIST_ID + '-' + state.activeIndex);
  }

  function buildList() {
    const list = document.createElement('div');
    list.id = LIST_ID;
    list.className = 'uma-address-suggestions';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Address suggestions');
    list.hidden = true;
    // Keep focus in the text box while a suggestion is being pressed.
    list.addEventListener('mousedown', function (event) { event.preventDefault(); });
    input.parentNode.classList.add('uma-address-anchor');
    input.parentNode.insertBefore(list, input.nextSibling);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', LIST_ID);
    input.setAttribute('aria-expanded', 'false');
    state.list = list;
  }

  function showPredictions(predictions) {
    hideList();
    if (!predictions.length || document.activeElement !== input) return;
    state.predictions = predictions;
    predictions.forEach(function (prediction, index) {
      const row = document.createElement('div');
      row.id = LIST_ID + '-' + index;
      row.className = 'uma-address-suggestion';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const main = document.createElement('strong');
      main.textContent = String(prediction.mainText || prediction.text || '');
      const secondary = document.createElement('span');
      secondary.textContent = prediction.secondaryText ? ' ' + String(prediction.secondaryText) : '';
      row.appendChild(main);
      row.appendChild(secondary);
      row.addEventListener('click', function () { selectPrediction(index); });
      state.list.appendChild(row);
    });
    const attribution = document.createElement('div');
    attribution.className = 'uma-address-attribution';
    attribution.setAttribute('translate', 'no');
    attribution.textContent = 'Google Maps';
    state.list.appendChild(attribution);
    state.list.style.top = (input.offsetTop + input.offsetHeight) + 'px';
    state.list.style.left = input.offsetLeft + 'px';
    state.list.style.width = input.offsetWidth + 'px';
    state.list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  async function requestSuggestions() {
    const text = String(input.value || '').trim();
    if (state.stopped || text.length < MIN_CHARACTERS) return;
    state.requestNumber += 1;
    const requestNumber = state.requestNumber;
    try {
      const places = google.maps.places;
      if (!state.token) state.token = new places.AutocompleteSessionToken();
      const result = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: text,
        includedRegionCodes: ['us'],
        includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route'],
        language: 'en-US',
        sessionToken: state.token
      });
      state.failures = 0;
      if (state.stopped || requestNumber !== state.requestNumber) return;
      showPredictions((result.suggestions || []).map(function (entry) { return entry.placePrediction; }).filter(Boolean));
    } catch (error) {
      state.failures += 1;
      if (requestNumber === state.requestNumber) hideList();
      if (state.failures >= MAX_FAILURES) stopSuggestions();
    }
  }

  function initializePlaces() {
    if (state.ready) return true;
    if (state.stopped || !window.google || !google.maps || !google.maps.places ||
        !google.maps.places.AutocompleteSuggestion || !google.maps.places.AutocompleteSessionToken) return false;
    buildList();
    state.ready = true;
    input.addEventListener('input', function () {
      if (state.publishing || state.stopped) return;
      clearTimeout(state.timer);
      state.requestNumber += 1;
      if (String(input.value || '').trim().length < MIN_CHARACTERS) {
        hideList();
        return;
      }
      state.timer = setTimeout(requestSuggestions, DELAY_MS);
    });
    input.addEventListener('keydown', function (event) {
      if (!state.predictions.length) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActive(state.activeIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActive(state.activeIndex < 0 ? state.predictions.length - 1 : state.activeIndex - 1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (state.activeIndex >= 0) selectPrediction(state.activeIndex);
      } else if (event.key === 'Escape') {
        closeSuggestions();
      }
    });
    input.addEventListener('blur', function () {
      // Selecting a suggestion already cleared the list; only an open list or pending search needs closing.
      clearTimeout(state.timer);
      hideList();
    });
    return true;
  }

  window.UMA_GOOGLE_PLACES = { initializePlaces, componentValue, cityValue, applyAddress };
  const key = String(window.UMA_RUNTIME_CONFIG && window.UMA_RUNTIME_CONFIG.googleMapsBrowserKey || '').trim();
  if (!key) return;

  // Google calls this when it rejects the key.
  window.gm_authFailure = stopSuggestions;
  if (initializePlaces()) return;
  if (state.scriptRequested) return;
  state.scriptRequested = true;

  const callbackName = '__umaGooglePlacesReady';
  window[callbackName] = initializePlaces;
  const script = document.createElement('script');
  script.async = true;
  script.dataset.umaGooglePlaces = 'true';
  script.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&libraries=places&callback=' + callbackName + '&loading=async&v=weekly';
  script.addEventListener('error', stopSuggestions);
  document.head.appendChild(script);
})();

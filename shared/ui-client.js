/*
 * Site Shelf — UI client.
 *
 * The single boundary UI surfaces (popup, overlay, manager) use to request
 * mutations and privileged actions from the background service worker.
 * Direct chrome.storage.local.set and chrome.tabs.create calls belong only in
 * overlay/background.js.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShelfClient = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function send(message) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(response);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function mutate(op) {
    var res = await send({ type: 'shelf:mutate', op: op });
    if (!res || !res.ok) {
      throw new Error((res && res.error) || 'Could not save.');
    }
    return res;
  }

  async function openSite(siteId, url) {
    var res = await send({ type: 'shelf:open', siteId: siteId || '', url: url });
    return Boolean(res && res.ok);
  }

  async function getCurrentTab() {
    try {
      return await send({ type: 'shelf:currentTab' });
    } catch (err) {
      return null;
    }
  }

  async function openManager() {
    var res = await send({ type: 'shelf:manage' });
    return Boolean(res && res.ok);
  }

  async function toggleOverlay() {
    var res = await send({ type: 'shelf:toggle' });
    return Boolean(res && res.ok);
  }

  function readStorage(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (data) {
          if (chrome.runtime.lastError) {
            resolve({});
            return;
          }
          resolve(data || {});
        });
      } catch (err) {
        resolve({});
      }
    });
  }

  function subscribe(cb) {
    var on = function (changes, area) {
      if (area !== 'local' || !changes.state) return;
      cb(changes.state.newValue, changes);
    };
    chrome.storage.onChanged.addListener(on);
    return function () {
      chrome.storage.onChanged.removeListener(on);
    };
  }

  return {
    mutate: mutate,
    openSite: openSite,
    getCurrentTab: getCurrentTab,
    openManager: openManager,
    toggleOverlay: toggleOverlay,
    readStorage: readStorage,
    subscribe: subscribe
  };
});

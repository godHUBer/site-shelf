/*
 * Site Shelf — zero-model deterministic NLP engine.
 * Pure vanilla JS, zero dependencies, zero DOM, zero network.
 *
 * Pipeline:
 *  1. Tokenize & fold diacritics
 *  2. Normalise synonyms & expand learned user vocabulary
 *  3. Extract intents, filters, and composable actions
 *  4. Rank search matches with TF-IDF + fuzzy matching
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SiteNLP = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_INACTIVE_DAYS = 30;
  var MS_PER_DAY = 86400000;

  var STOP_WORDS = {
    the: 1, a: 1, an: 1, me: 1, my: 1, those: 1, these: 1, that: 1, this: 1,
    i: 1, we: 1, you: 1, it: 1, them: 1, they: 1, all: 1, some: 1, any: 1,
    websites: 1, website: 1, sites: 1, site: 1, bookmarks: 1, bookmark: 1,
    pages: 1, page: 1, links: 1, link: 1, urls: 1, url: 1,
    have: 1, has: 1, had: 1, havent: 1, didnt: 1, not: 1, no: 1,
    please: 1, can: 1, could: 1, would: 1, into: 1, to: 1, in: 1, on: 1,
    for: 1, of: 1, with: 1, from: 1, and: 1, then: 1, than: 1,
    visited: 1, opened: 1, used: 1, seen: 1, been: 1
  };

  var SYNONYMS = {
    // Intents
    show: 'find', list: 'find', search: 'find', get: 'find', filter: 'find',
    put: 'move', send: 'move', assign: 'move', categorize: 'move', group: 'move',
    remove: 'delete', trash: 'delete', drop: 'delete',
    star: 'pin', favorite: 'pin', favourite: 'pin',
    unstar: 'unpin',
    order: 'sort', rank: 'sort',
    // Activity / time
    unused: 'inactive', stale: 'inactive', untouched: 'inactive', forgotten: 'inactive',
    old: 'inactive', rarely: 'inactive', never: 'inactive',
    recently: 'recent', lately: 'recent', today: 'recent', active: 'recent',
    // Priority / status / special
    important: 'high', urgent: 'high', top: 'high',
    minor: 'low',
    starred: 'pinned', favorites: 'pinned', favourite: 'pinned',
    duplicate: 'duplicates', dupe: 'duplicates', dupes: 'duplicates',
    frequently: 'frequent', popular: 'frequent',
    unarchive: 'unarchive', restore: 'unarchive'
  };

  function fold(s) {
    return String(s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function tokenize(text) {
    var clean = fold(text).replace(/['’]/g, '');
    return clean.match(/[a-z0-9._-]+/g) || [];
  }

  /* ------------------------------------------------------ vocabulary */

  function normalizeVocab(rawVocab) {
    var out = {};
    if (!rawVocab || typeof rawVocab !== 'object') return out;
    var keys = Object.keys(rawVocab);
    for (var i = 0; i < keys.length && i < 200; i++) {
      var k = fold(keys[i]).trim();
      var v = rawVocab[keys[i]];
      var target = typeof v === 'string' ? v : (v && typeof v.maps_to === 'string' ? v.maps_to : '');
      if (k && target) out[k] = { maps_to: target.trim() };
    }
    return out;
  }

  function learnVocab(rawLearned, phrase, targetGroup) {
    var learned = rawLearned && typeof rawLearned === 'object' ? Object.assign({}, rawLearned) : {};
    var vocab = normalizeVocab(learned.vocab);
    var key = fold(phrase).trim();
    if (key && targetGroup && String(targetGroup).trim()) {
      vocab[key] = { maps_to: String(targetGroup).trim() };
    }
    learned.vocab = vocab;
    return learned;
  }

  function removeVocab(rawLearned, phrase) {
    var learned = rawLearned && typeof rawLearned === 'object' ? Object.assign({}, rawLearned) : {};
    var vocab = normalizeVocab(learned.vocab);
    var key = fold(phrase).trim();
    if (key) delete vocab[key];
    learned.vocab = vocab;
    return learned;
  }

  function resolveVocab(text, vocab) {
    var norm = normalizeVocab(vocab);
    var folded = fold(text);
    var keys = Object.keys(norm);
    // Longest phrase match first.
    keys.sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (folded.indexOf(k) !== -1) {
        return { phrase: k, target: norm[k].maps_to };
      }
    }
    return null;
  }

  /* ------------------------------------------------------ fuzzy + TF-IDF */

  function isSubsequence(needle, hay) {
    var j = 0;
    for (var i = 0; i < hay.length && j < needle.length; i++) {
      if (hay[i] === needle[j]) j++;
    }
    return j === needle.length;
  }

  function isFuzzyMatch(a, b) {
    if (a === b) return true;
    var la = a.length;
    var lb = b.length;
    if (Math.abs(la - lb) > 2) return false;

    // 1-edit Damerau-Levenshtein (handles insertions, deletions, substitutions,
    // and adjacent transpositions like "pytohn" -> "python").
    if (Math.abs(la - lb) <= 1) {
      var i = 0, j = 0, diffs = 0;
      while (i < la && j < lb) {
        if (a[i] === b[j]) {
          i++; j++;
        } else if (i + 1 < la && j + 1 < lb && a[i] === b[j + 1] && a[i + 1] === b[j]) {
          diffs++;
          if (diffs > 1) break;
          i += 2; j += 2;
        } else {
          diffs++;
          if (diffs > 1) break;
          if (la > lb) i++;
          else if (lb > la) j++;
          else { i++; j++; }
        }
      }
      if (i < la || j < lb) diffs++;
      if (diffs <= 1) return true;
    }

    // Subsequence fallback for dropped letters (e.g. "pythn" -> "python").
    if (la >= 3 && isSubsequence(a, b)) return true;

    // Allow up to 2 edits on longer words (>= 6 chars, e.g. "yotuube" -> "youtube").
    if (la >= 6 && lb >= 6) {
      var prev = new Array(lb + 1);
      var curr = new Array(lb + 1);
      for (var k = 0; k <= lb; k++) prev[k] = k;
      for (var r = 1; r <= la; r++) {
        curr[0] = r;
        var rowMin = curr[0];
        for (var c = 1; c <= lb; c++) {
          var cost = a[r - 1] === b[c - 1] ? 0 : 1;
          curr[c] = Math.min(prev[c] + 1, curr[c - 1] + 1, prev[c - 1] + cost);
          if (curr[c] < rowMin) rowMin = curr[c];
        }
        if (rowMin > 2) return false;
        var tmp = prev; prev = curr; curr = tmp;
      }
      return prev[lb] <= 2;
    }

    return false;
  }

  function siteText(site) {
    return fold([
      site.title || '',
      site.group || '',
      Array.isArray(site.tags) ? site.tags.join(' ') : '',
      Array.isArray(site.aliases) ? site.aliases.join(' ') : '',
      site.url || '',
      site.note || '',
      site.description || ''
    ].join(' '));
  }

  function scoreSites(sites, topics) {
    if (!topics || topics.length === 0) {
      return sites.map(function (s) { return { site: s, score: 1 }; });
    }

    var n = sites.length || 1;
    var docs = sites.map(siteText);
    var df = {};

    for (var t = 0; t < topics.length; t++) {
      var term = topics[t];
      var count = 0;
      for (var d = 0; d < docs.length; d++) {
        if (docs[d].indexOf(term) !== -1) count++;
      }
      df[term] = count;
    }

    var results = [];
    for (var i = 0; i < sites.length; i++) {
      var hay = docs[i];
      var words = hay.match(/[a-z0-9]+/g) || [];
      var total = 0;
      var matchedAll = true;

      for (var k = 0; k < topics.length; k++) {
        var tk = topics[k];
        var idf = Math.log(1 + n / (1 + (df[tk] || 0)));
        var tf = 0;
        if (hay.indexOf(tk) !== -1) {
          tf = 1.0;
          if (fold(sites[i].title).indexOf(tk) !== -1) tf += 1.5;
          if (Array.isArray(sites[i].tags) && sites[i].tags.indexOf(tk) !== -1) tf += 1.2;
        } else {
          // Fuzzy fallback: transpositions, dropped/doubled letters, and typos
          for (var w = 0; w < words.length; w++) {
            if (tk.length >= 3 && isFuzzyMatch(tk, words[w])) {
              tf = 0.45;
              break;
            }
          }
        }
        if (tf === 0) { matchedAll = false; break; }
        total += tf * idf;
      }

      if (matchedAll && total > 0) {
        results.push({ site: sites[i], score: total });
      }
    }

    results.sort(function (a, b) { return b.score - a.score; });
    return results;
  }

  /* ------------------------------------------------------ parse + plan */

  function parseCommand(text, rawLearned) {
    var vocab = rawLearned && rawLearned.vocab ? rawLearned.vocab : {};
    var raw = String(text || '').trim();
    if (!raw) {
      return {
        intent: 'search',
        entities: { topic: [], activity: null, time: null },
        filters: { topics: [] },
        action: null,
        pipeline: ['search']
      };
    }

    // Detect composable "move ... to <Target>" or "and move ... to <Target>"
    var moveMatch = raw.match(/\b(?:and\s+)?(?:move|put|send|group|categorize)\b(?:\s+them|\s+these|\s+those)?\s+(?:to|into|in|under)\s+([a-z0-9 _-]+)$/i);
    var targetGroup = moveMatch ? moveMatch[1].trim() : '';
    var filterPart = moveMatch ? raw.slice(0, moveMatch.index).trim() : raw;

    var targetVocab = targetGroup ? resolveVocab(targetGroup, vocab) : null;
    if (targetGroup && targetVocab && fold(targetGroup) === targetVocab.phrase) {
      targetGroup = targetVocab.target;
    }
    var vocabHit = !targetGroup ? resolveVocab(filterPart, vocab) : null;

    var tokens = tokenize(filterPart);
    var normalized = tokens.map(function (t) { return SYNONYMS[t] || t; });

    var intent = 'search';
    var action = null;
    var pipeline = ['search'];
    var sortMode = null;

    if (targetGroup) {
      intent = 'move';
      action = { kind: 'move', targetGroup: targetGroup };
      pipeline = ['filter', 'move'];
    } else if (normalized.indexOf('duplicates') !== -1 && normalized.indexOf('delete') !== -1) {
      intent = 'dedupe';
      action = { kind: 'dedupe' };
      pipeline = ['find-duplicates', 'remove'];
    } else if (normalized.indexOf('sort') !== -1 && (normalized.indexOf('recent') !== -1 || normalized.indexOf('frequent') !== -1 || normalized.indexOf('auto') !== -1)) {
      intent = 'sort';
      sortMode = normalized.indexOf('frequent') !== -1 ? 'frequency' : (normalized.indexOf('auto') !== -1 ? 'auto' : 'recency');
      action = { kind: 'sort', sortMode: sortMode };
      pipeline = ['sort'];
    } else if (normalized.indexOf('archive') !== -1) {
      intent = 'archive';
      action = { kind: 'archive' };
      pipeline = ['filter', 'archive'];
    } else if (normalized.indexOf('unarchive') !== -1) {
      intent = 'unarchive';
      action = { kind: 'unarchive' };
      pipeline = ['filter', 'unarchive'];
    } else if (normalized.indexOf('delete') !== -1 && (normalized.indexOf('inactive') !== -1 || normalized.indexOf('pinned') !== -1 || tokens.length > 1)) {
      intent = 'delete';
      action = { kind: 'delete' };
      pipeline = ['filter', 'delete'];
    } else if (normalized.indexOf('pin') !== -1 && tokens[0] && (SYNONYMS[tokens[0]] || tokens[0]) === 'pin') {
      intent = 'pin';
      action = { kind: 'pin' };
      pipeline = ['filter', 'pin'];
    } else if (normalized.indexOf('unpin') !== -1) {
      intent = 'unpin';
      action = { kind: 'unpin' };
      pipeline = ['filter', 'unpin'];
    }

    var filters = {
      topics: [],
      activity: null,
      timeDays: DEFAULT_INACTIVE_DAYS,
      pinned: null,
      priority: null,
      group: null,
      archived: null
    };

    // Detect negation like "haven't visited recently" -> inactive
    var hasNegation = /\b(havent|haven't|not|never|didnt|didn't)\b/i.test(raw);
    var timeLabel = null;

    for (var i = 0; i < normalized.length; i++) {
      var tok = normalized[i];
      if (tok === 'inactive') {
        filters.activity = 'inactive';
      } else if (tok === 'recent') {
        filters.activity = hasNegation ? 'inactive' : 'recent';
        timeLabel = 'recently';
      } else if (tok === 'pinned') {
        filters.pinned = true;
      } else if (tok === 'high' || tok === 'low') {
        filters.priority = tok;
      } else if (tok === 'archived') {
        filters.archived = true;
      } else if (tok === 'find' || tok === 'move' || tok === 'delete' || tok === 'archive' || tok === 'unarchive' || tok === 'pin' || tok === 'unpin' || tok === 'sort' || tok === 'duplicates' || tok === 'frequent' || tok === 'auto') {
        continue;
      } else if (!STOP_WORDS[tok] && tok.length >= 2) {
        filters.topics.push(tok);
      }
    }

    // If a learned vocab phrase was in the filter (e.g. "show workshop"), map to group filter
    if (!targetGroup && vocabHit) {
      filters.group = vocabHit.target;
      var phraseTokens = tokenize(vocabHit.phrase);
      filters.topics = filters.topics.filter(function (t) { return phraseTokens.indexOf(t) === -1; });
    }

    return {
      intent: intent,
      entities: {
        topic: filters.topics.slice(),
        activity: filters.activity,
        time: timeLabel,
        pinned: filters.pinned,
        priority: filters.priority,
        group: targetGroup || filters.group,
        sortMode: sortMode,
        duplicates: intent === 'dedupe'
      },
      filters: filters,
      action: action,
      pipeline: pipeline
    };
  }

  function applyFilters(sites, filters, now) {
    var ts = typeof now === 'number' ? now : Date.now();
    var cutoff = ts - (filters.timeDays || DEFAULT_INACTIVE_DAYS) * MS_PER_DAY;

    var filtered = sites.filter(function (s) {
      if (filters.pinned === true && !s.pinned) return false;
      if (filters.priority && s.priority !== filters.priority) return false;
      if (filters.group && fold(s.group) !== fold(filters.group)) return false;
      if (filters.archived === true && s.archived !== true) return false;
      if (filters.activity === 'inactive') {
        if ((s.lastUsedAt || 0) >= cutoff && (s.uses || 0) > 0) return false;
      } else if (filters.activity === 'recent') {
        if ((s.lastUsedAt || 0) < cutoff) return false;
      }
      return true;
    });

    return scoreSites(filtered, filters.topics).map(function (r) { return r.site; });
  }

  function query(sites, text, rawLearned, now) {
    var parsed = parseCommand(text, rawLearned);
    return {
      parsed: parsed,
      sites: applyFilters(sites || [], parsed.filters, now)
    };
  }

  return {
    tokenize: tokenize,
    normalizeVocab: normalizeVocab,
    learnVocab: learnVocab,
    removeVocab: removeVocab,
    parseCommand: parseCommand,
    applyFilters: applyFilters,
    query: query
  };
});

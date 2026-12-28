/*
 * Site Shelf — adaptive auto-sorting & preference learning engine.
 * Pure, zero dependencies, zero DOM, zero network.
 *
 * Responsibilities:
 *  1. Built-in baseline rules for common domains/keywords (cold start).
 *  2. Learning from user actions (manual group/tag/priority edits, confirming
 *     suggestions, and opening sites) stored in state.learned.
 *  3. Auto-classifying sites while explicitly marking what was auto-sorted
 *     (autoSorted, autoSortReason, autoSortFields, autoSortedAt) so users can
 *     review and customize at any time.
 *  4. Respecting manual overrides (autoLocked) — never overwrites user choices.
 *  5. Adaptive ranking score for sortMode === 'auto'.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AutoSort = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_HOST_RULES = 400;
  var MAX_KEYWORD_RULES = 400;
  var MAX_GROUP_STATS = 100;

  var STOP_WORDS = {
    the: 1, and: 1, for: 1, with: 1, from: 1, that: 1, this: 1, your: 1,
    you: 1, are: 1, was: 1, were: 1, have: 1, has: 1, not: 1, but: 1,
    all: 1, any: 1, can: 1, get: 1, new: 1, one: 1, out: 1, our: 1,
    home: 1, page: 1, site: 1, web: 1, www: 1, com: 1, org: 1, net: 1,
    http: 1, https: 1, app: 1, welcome: 1, login: 1, sign: 1, official: 1
  };

  // Baseline cold-start rules used only when the user hasn't taught a preference yet.
  var HOST_DEFAULTS = [
    { match: /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|stackoverflow\.com|npmjs\.com|pypi\.org|crates\.io|codepen\.io|replit\.com|vercel\.com|netlify\.com|cloudflare\.com|developer\.mozilla\.org|docs\.rs)$/i, group: 'Dev', tags: ['dev'] },
    { match: /(^|\.)(openai\.com|anthropic\.com|claude\.ai|chatgpt\.com|gemini\.google\.com|huggingface\.co|perplexity\.ai|midjourney\.com|deepseek\.com)$/i, group: 'AI', tags: ['ai'] },
    { match: /(^|\.)(youtube\.com|youtu\.be|netflix\.com|twitch\.tv|spotify\.com|soundcloud\.com|vimeo\.com|primevideo\.com|disneyplus\.com)$/i, group: 'Media', tags: ['media'] },
    { match: /(^|\.)(x\.com|twitter\.com|reddit\.com|instagram\.com|linkedin\.com|facebook\.com|threads\.net|discord\.com|bsky\.app|mastodon\.social)$/i, group: 'Social', tags: ['social'] },
    { match: /(^|\.)(docs\.google\.com|drive\.google\.com|mail\.google\.com|notion\.so|figma\.com|linear\.app|slack\.com|trello\.com|asana\.com|airtable\.com|outlook\.com|zoom\.us|calendar\.google\.com)$/i, group: 'Work', tags: ['work'] },
    { match: /(^|\.)(amazon\.\w+|ebay\.\w+|flipkart\.com|etsy\.com|bestbuy\.com|walmart\.com|aliexpress\.com)$/i, group: 'Shopping', tags: ['shopping'] },
    { match: /(^|\.)(news\.ycombinator\.com|bbc\.com|theverge\.com|techcrunch\.com|arstechnica\.com|reuters\.com|bloomberg\.com|nytimes\.com|medium\.com|substack\.com)$/i, group: 'Reading', tags: ['reading'] },
    { match: /(^|\.)(coursera\.org|udemy\.com|edx\.org|khanacademy\.org|leetcode\.com|arxiv\.org|wikipedia\.org)$/i, group: 'Learning', tags: ['learning'] }
  ];

  var KEYWORD_DEFAULTS = [
    { match: /\b(docs|documentation|api|sdk|reference|git|repo|deploy|console|dashboard|terminal|localhost|dev)\b/i, group: 'Dev', tags: ['dev'] },
    { match: /\b(mail|inbox|calendar|meeting|invoice|sheet|slides|workspace|tasks|kanban|project)\b/i, group: 'Work', tags: ['work'] },
    { match: /\b(llm|gpt|prompt|model|neural|diffusion|ai)\b/i, group: 'AI', tags: ['ai'] },
    { match: /\b(video|stream|music|podcast|playlist|watch|listen)\b/i, group: 'Media', tags: ['media'] },
    { match: /\b(course|tutorial|learn|guide|lecture|paper|wiki|study)\b/i, group: 'Learning', tags: ['learning'] },
    { match: /\b(news|article|blog|essay|newsletter|press)\b/i, group: 'Reading', tags: ['reading'] },
    { match: /\b(shop|store|cart|checkout|deal|price|buy)\b/i, group: 'Shopping', tags: ['shopping'] }
  ];

  /* ---------------------------------------------------------------- helpers */

  function emptyLearned() {
    return {
      hostRules: {},
      keywordRules: {},
      groupStats: {},
      rankPrefs: {
        recencyWeight: 0.55,
        frequencyWeight: 0.30,
        groupBoostWeight: 0.15
      },
      vocab: {},
      updatedAt: 0
    };
  }

  function clamp(num, min, max) {
    return Math.max(min, Math.min(max, num));
  }

  function normalizeLearned(raw) {
    var base = emptyLearned();
    if (!raw || typeof raw !== 'object') return base;

    if (raw.hostRules && typeof raw.hostRules === 'object') {
      var hostKeys = Object.keys(raw.hostRules);
      for (var i = 0; i < hostKeys.length && i < MAX_HOST_RULES; i++) {
        var hk = hostKeys[i];
        var rule = raw.hostRules[hk];
        if (!rule || typeof rule !== 'object') continue;
        base.hostRules[hk] = {
          group: typeof rule.group === 'string' ? rule.group.slice(0, 40) : '',
          tags: Array.isArray(rule.tags) ? rule.tags.slice(0, 10) : [],
          priority: rule.priority === 'high' || rule.priority === 'low' ? rule.priority : 'normal',
          count: typeof rule.count === 'number' && isFinite(rule.count) && rule.count > 0 ? Math.floor(rule.count) : 1,
          updatedAt: typeof rule.updatedAt === 'number' && isFinite(rule.updatedAt) ? rule.updatedAt : 0
        };
      }
    }

    if (raw.keywordRules && typeof raw.keywordRules === 'object') {
      var kwKeys = Object.keys(raw.keywordRules);
      for (var j = 0; j < kwKeys.length && j < MAX_KEYWORD_RULES; j++) {
        var kk = kwKeys[j];
        var kw = raw.keywordRules[kk];
        if (!kw || typeof kw !== 'object' || typeof kw.group !== 'string' || !kw.group) continue;
        base.keywordRules[kk] = {
          group: kw.group.slice(0, 40),
          count: typeof kw.count === 'number' && isFinite(kw.count) && kw.count > 0 ? Math.floor(kw.count) : 1,
          updatedAt: typeof kw.updatedAt === 'number' && isFinite(kw.updatedAt) ? kw.updatedAt : 0
        };
      }
    }

    if (raw.groupStats && typeof raw.groupStats === 'object') {
      var gsKeys = Object.keys(raw.groupStats);
      for (var k = 0; k < gsKeys.length && k < MAX_GROUP_STATS; k++) {
        var gk = gsKeys[k];
        var gs = raw.groupStats[gk];
        if (!gs || typeof gs !== 'object') continue;
        base.groupStats[gk] = {
          uses: typeof gs.uses === 'number' && isFinite(gs.uses) && gs.uses >= 0 ? Math.floor(gs.uses) : 0,
          lastUsedAt: typeof gs.lastUsedAt === 'number' && isFinite(gs.lastUsedAt) ? gs.lastUsedAt : 0
        };
      }
    }

    if (raw.rankPrefs && typeof raw.rankPrefs === 'object') {
      var rw = Number(raw.rankPrefs.recencyWeight);
      var fw = Number(raw.rankPrefs.frequencyWeight);
      var gw = Number(raw.rankPrefs.groupBoostWeight);
      if (isFinite(rw) && isFinite(fw) && isFinite(gw) && rw + fw + gw > 0) {
        var sum = rw + fw + gw;
        base.rankPrefs = {
          recencyWeight: Number((rw / sum).toFixed(4)),
          frequencyWeight: Number((fw / sum).toFixed(4)),
          groupBoostWeight: Number((gw / sum).toFixed(4))
        };
      }
    }

    if (raw.vocab && typeof raw.vocab === 'object') {
      var vKeys = Object.keys(raw.vocab);
      for (var v = 0; v < vKeys.length && v < 200; v++) {
        var vk = vKeys[v];
        var vv = raw.vocab[vk];
        var target = typeof vv === 'string' ? vv : (vv && typeof vv.maps_to === 'string' ? vv.maps_to : '');
        if (vk && target) base.vocab[vk] = { maps_to: target };
      }
    }

    if (typeof raw.updatedAt === 'number' && isFinite(raw.updatedAt)) {
      base.updatedAt = raw.updatedAt;
    }

    return base;
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
    } catch (e) {
      return '';
    }
  }

  function rootDomainOf(host) {
    if (!host || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost') return host;
    var parts = host.split('.');
    if (parts.length <= 2) return host;
    return parts.slice(-2).join('.');
  }

  function tokenize(site) {
    var path = '';
    try { path = new URL(site.url).pathname || ''; } catch (e) { /* ignore */ }
    var text = [site.title || '', path.replace(/[\/_\-.]+/g, ' ')].join(' ').toLowerCase();
    var parts = text.match(/[a-z0-9]{3,24}/g) || [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < parts.length && out.length < 16; i++) {
      var w = parts[i];
      if (STOP_WORDS[w] || /^\d+$/.test(w) || seen[w]) continue;
      seen[w] = true;
      out.push(w);
    }
    return out;
  }

  function pruneMap(map, maxSize) {
    var keys = Object.keys(map);
    if (keys.length <= maxSize) return;
    keys.sort(function (a, b) {
      var ca = (map[a].count || map[a].uses || 0);
      var cb = (map[b].count || map[b].uses || 0);
      if (ca !== cb) return ca - cb;
      return (map[a].updatedAt || map[a].lastUsedAt || 0) - (map[b].updatedAt || map[b].lastUsedAt || 0);
    });
    var excess = keys.length - maxSize;
    for (var i = 0; i < excess; i++) delete map[keys[i]];
  }

  function mergeTags(existing, suggested) {
    var out = [];
    var seen = Object.create(null);
    var all = (Array.isArray(existing) ? existing : []).concat(Array.isArray(suggested) ? suggested : []);
    for (var i = 0; i < all.length; i++) {
      var t = String(all[i] || '').trim().toLowerCase();
      if (!t || seen[t]) continue;
      seen[t] = true;
      out.push(t);
    }
    return out;
  }

  /* ------------------------------------------------------------- classify */

  /**
   * Predict group/tags/priority for a site.
   * Preference order:
   *  1. Exact learned host rule
   *  2. Learned root-domain rule
   *  3. Learned keyword consensus from user's manual edits
   *  4. Built-in domain heuristics
   *  5. Built-in keyword heuristics
   *
   * @returns {{group: string, tags: string[], priority: string, source: string, reason: string} | null}
   */
  function suggestForSite(site, rawLearned) {
    if (!site || !site.url) return null;
    var learned = normalizeLearned(rawLearned);
    var host = hostOf(site.url);
    var root = rootDomainOf(host);

    // 1. Exact host rule learned from user
    if (host && learned.hostRules[host]) {
      var hr = learned.hostRules[host];
      if (hr.group || (hr.tags && hr.tags.length > 0)) {
        return {
          group: hr.group || '',
          tags: hr.tags ? hr.tags.slice() : [],
          priority: hr.priority || 'normal',
          source: 'learned-host',
          reason: 'Auto-sorted from your preference for ' + host + (hr.group ? ' → ' + hr.group : '')
        };
      }
    }

    // 2. Root domain rule learned from user (e.g. docs.github.com -> github.com)
    if (root && root !== host && learned.hostRules[root]) {
      var rr = learned.hostRules[root];
      if (rr.group || (rr.tags && rr.tags.length > 0)) {
        return {
          group: rr.group || '',
          tags: rr.tags ? rr.tags.slice() : [],
          priority: rr.priority || 'normal',
          source: 'learned-domain',
          reason: 'Auto-sorted from your preference for ' + root + (rr.group ? ' → ' + rr.group : '')
        };
      }
    }

    // 3. Learned keyword affinities (sum weights by group)
    var tokens = tokenize(site);
    var votes = Object.create(null);
    var bestToken = '';
    var bestTokenScore = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      var kr = learned.keywordRules[tk];
      if (!kr || !kr.group) continue;
      votes[kr.group] = (votes[kr.group] || 0) + kr.count;
      if (kr.count > bestTokenScore) {
        bestTokenScore = kr.count;
        bestToken = tk;
      }
    }
    var bestGroup = '';
    var bestScore = 0;
    var voteGroups = Object.keys(votes);
    for (var g = 0; g < voteGroups.length; g++) {
      var vg = voteGroups[g];
      if (votes[vg] > bestScore) {
        bestScore = votes[vg];
        bestGroup = vg;
      }
    }
    if (bestGroup && bestScore >= 2) {
      return {
        group: bestGroup,
        tags: [],
        priority: 'normal',
        source: 'learned-keyword',
        reason: 'Auto-sorted from keyword "' + bestToken + '" → ' + bestGroup
      };
    }

    // 4. Built-in host heuristic (cold start)
    for (var h = 0; h < HOST_DEFAULTS.length; h++) {
      if (HOST_DEFAULTS[h].match.test(host)) {
        return {
          group: HOST_DEFAULTS[h].group,
          tags: HOST_DEFAULTS[h].tags.slice(),
          priority: 'normal',
          source: 'heuristic-host',
          reason: 'Auto-sorted by site category (' + host + ' → ' + HOST_DEFAULTS[h].group + ')'
        };
      }
    }

    // 5. Built-in keyword heuristic (cold start)
    var haystack = [site.title || '', site.url || ''].join(' ');
    for (var k = 0; k < KEYWORD_DEFAULTS.length; k++) {
      if (KEYWORD_DEFAULTS[k].match.test(haystack)) {
        return {
          group: KEYWORD_DEFAULTS[k].group,
          tags: KEYWORD_DEFAULTS[k].tags.slice(),
          priority: 'normal',
          source: 'heuristic-keyword',
          reason: 'Auto-sorted by matching topic → ' + KEYWORD_DEFAULTS[k].group
        };
      }
    }

    return null;
  }

  /* ------------------------------------------------------------- learning */

  /**
   * Learn user preferences from a manually set/confirmed site record.
   * Returns a new learned object (never mutates input).
   */
  function learnFromSite(rawLearned, site, now) {
    var learned = normalizeLearned(rawLearned);
    if (!site || !site.url) return learned;
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();
    var group = typeof site.group === 'string' ? site.group.trim() : '';
    var tags = Array.isArray(site.tags) ? site.tags : [];
    var priority = site.priority === 'high' || site.priority === 'low' ? site.priority : 'normal';

    if (!group && tags.length === 0 && priority === 'normal') {
      return learned;
    }

    var host = hostOf(site.url);
    if (host) {
      var prev = learned.hostRules[host];
      var nextCount = prev && prev.group === group ? prev.count + 1 : 1;
      learned.hostRules[host] = {
        group: group || (prev ? prev.group : ''),
        tags: mergeTags(prev && prev.group === group ? prev.tags : [], tags).slice(0, 10),
        priority: priority,
        count: nextCount,
        updatedAt: ts
      };
      pruneMap(learned.hostRules, MAX_HOST_RULES);
    }

    if (group) {
      var tokens = tokenize(site);
      for (var i = 0; i < tokens.length; i++) {
        var tk = tokens[i];
        var prevKw = learned.keywordRules[tk];
        if (prevKw && prevKw.group.toLowerCase() === group.toLowerCase()) {
          learned.keywordRules[tk] = { group: group, count: prevKw.count + 1, updatedAt: ts };
        } else if (prevKw && prevKw.count > 1) {
          // Decay conflicting keyword rule before flipping it.
          learned.keywordRules[tk] = { group: prevKw.group, count: prevKw.count - 1, updatedAt: ts };
        } else {
          learned.keywordRules[tk] = { group: group, count: 1, updatedAt: ts };
        }
      }
      pruneMap(learned.keywordRules, MAX_KEYWORD_RULES);
    }

    learned.updatedAt = ts;
    return learned;
  }

  /**
   * Scan existing sites and rebuild/enrich learned rules from real user data.
   * Skips unconfirmed auto-sorted sites so guesses are never treated as truth.
   * Also seeds groupStats from each site's recorded uses/lastUsedAt.
   *
   * @returns {{ learned: object, sitesScanned: number }}
   */
  function learnFromSites(sites, rawLearned, opts) {
    opts = opts || {};
    var merge = opts.merge === true;
    var learned = merge ? normalizeLearned(rawLearned) : emptyLearned();
    var list = Array.isArray(sites) ? sites : [];
    var scanned = 0;

    for (var i = 0; i < list.length; i++) {
      var site = list[i];
      if (!site || !site.url) continue;

      // Always aggregate usage affinity from sites that already belong to a group
      // (unless they are unconfirmed auto-sorted guesses).
      var isUnconfirmedAuto = site.autoSorted === true && site.autoLocked !== true;
      if (isUnconfirmedAuto) continue;

      var hasSignal = Boolean(
        (site.group && site.group.trim()) ||
        (Array.isArray(site.tags) && site.tags.length > 0) ||
        site.priority === 'high' ||
        site.priority === 'low'
      );
      if (!hasSignal) continue;

      scanned++;
      learned = learnFromSite(learned, site, site.updatedAt || site.createdAt || Date.now());

      if (site.group && (site.uses > 0 || site.lastUsedAt > 0)) {
        var gk = site.group.trim().toLowerCase();
        var prev = learned.groupStats[gk] || { uses: 0, lastUsedAt: 0 };
        learned.groupStats[gk] = {
          uses: prev.uses + (site.uses || 0),
          lastUsedAt: Math.max(prev.lastUsedAt, site.lastUsedAt || 0)
        };
      }
    }

    pruneMap(learned.groupStats, MAX_GROUP_STATS);
    learned.updatedAt = Date.now();
    return { learned: learned, sitesScanned: scanned };
  }

  /**
   * Learn from a site open event: updates group usage affinity and gently
   * adapts recency vs frequency ranking weights.
   */
  function learnFromOpen(rawLearned, site, allSites, now) {
    var learned = normalizeLearned(rawLearned);
    if (!site) return learned;
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();

    if (site.group) {
      var key = site.group.toLowerCase();
      var prev = learned.groupStats[key] || { uses: 0, lastUsedAt: 0 };
      learned.groupStats[key] = {
        uses: prev.uses + 1,
        lastUsedAt: ts
      };
      pruneMap(learned.groupStats, MAX_GROUP_STATS);
    }

    // Gently adapt recency vs frequency weight based on the opened site's profile.
    if (Array.isArray(allSites) && allSites.length >= 2) {
      var maxUses = 0;
      var maxRecent = 0;
      for (var i = 0; i < allSites.length; i++) {
        if ((allSites[i].uses || 0) > maxUses) maxUses = allSites[i].uses || 0;
        if ((allSites[i].lastUsedAt || 0) > maxRecent) maxRecent = allSites[i].lastUsedAt || 0;
      }

      var isFreqFav = maxUses > 2 && (site.uses || 0) >= maxUses * 0.5;
      var isRecentFav = maxRecent > 0 && (site.lastUsedAt || 0) >= maxRecent - 86400000;

      var step = 0.02;
      var rw = learned.rankPrefs.recencyWeight;
      var fw = learned.rankPrefs.frequencyWeight;
      var gw = learned.rankPrefs.groupBoostWeight;

      if (isFreqFav && !isRecentFav) {
        fw = clamp(fw + step, 0.10, 0.70);
        rw = clamp(rw - step, 0.15, 0.75);
      } else if (isRecentFav && !isFreqFav) {
        rw = clamp(rw + step, 0.15, 0.75);
        fw = clamp(fw - step, 0.10, 0.70);
      }

      var sum = rw + fw + gw;
      learned.rankPrefs = {
        recencyWeight: Number((rw / sum).toFixed(4)),
        frequencyWeight: Number((fw / sum).toFixed(4)),
        groupBoostWeight: Number((gw / sum).toFixed(4))
      };
    }

    learned.updatedAt = ts;
    return learned;
  }

  /* --------------------------------------------------------------- apply */

  /**
   * Apply auto-sort suggestion to a single site if it isn't locked by the user.
   * Returns { site, changed }.
   */
  function applyToSite(site, learned, opts) {
    opts = opts || {};
    if (!site || site.autoLocked === true) {
      return { site: site, changed: false };
    }
    var force = opts.force === true;
    var hasGroup = Boolean(site.group && site.group.trim());
    if (hasGroup && !force && site.autoSorted !== true) {
      return { site: site, changed: false };
    }

    var suggestion = suggestForSite(site, learned);
    if (!suggestion) return { site: site, changed: false };

    var fields = [];
    var next = Object.assign({}, site);

    if ((!hasGroup || force || site.autoSorted === true) && suggestion.group && suggestion.group !== site.group) {
      next.group = suggestion.group;
      fields.push('group');
    }

    if (suggestion.tags && suggestion.tags.length > 0) {
      var merged = mergeTags(site.tags, suggestion.tags);
      if (merged.length > (Array.isArray(site.tags) ? site.tags.length : 0)) {
        next.tags = merged;
        fields.push('tags');
      }
    }

    if (suggestion.priority && suggestion.priority !== 'normal' && site.priority === 'normal') {
      next.priority = suggestion.priority;
      fields.push('priority');
    }

    if (fields.length === 0) {
      return { site: site, changed: false };
    }

    var ts = typeof opts.now === 'number' ? opts.now : Date.now();
    next.autoSorted = true;
    next.autoSortReason = suggestion.reason;
    next.autoSortFields = fields;
    next.autoSortedAt = ts;
    next.updatedAt = ts;

    return { site: next, changed: true };
  }

  /**
   * Run auto-sort across all eligible sites in an array.
   * @returns {{ sites: Array, count: number }}
   */
  function applyToAll(sites, learned, opts) {
    var list = Array.isArray(sites) ? sites : [];
    var count = 0;
    var out = list.map(function (site) {
      var res = applyToSite(site, learned, opts);
      if (res.changed) count++;
      return res.site;
    });
    return { sites: out, count: count };
  }

  /* -------------------------------------------------------------- ranking */

  /**
   * Compute an adaptive ranking score (higher = shown earlier) for sortMode === 'auto'.
   */
  function computeScore(site, rawLearned, now) {
    var learned = normalizeLearned(rawLearned);
    var ts = typeof now === 'number' ? now : Date.now();
    var prefs = learned.rankPrefs;

    // Recency decays smoothly over ~14 days.
    var recency = 0;
    if (site.lastUsedAt > 0) {
      var ageDays = Math.max(0, (ts - site.lastUsedAt) / 86400000);
      recency = Math.exp(-ageDays / 14);
    }

    // Frequency saturates logarithmically so one old bookmark doesn't dominate forever.
    var freq = site.uses > 0 ? Math.min(1, Math.log1p(site.uses) / Math.log1p(50)) : 0;

    // Group preference boost from learned groupStats.
    var groupBoost = 0;
    if (site.group) {
      var gs = learned.groupStats[site.group.toLowerCase()];
      if (gs && gs.uses > 0) {
        groupBoost = Math.min(1, Math.log1p(gs.uses) / Math.log1p(40));
      }
    }

    return (
      recency * prefs.recencyWeight +
      freq * prefs.frequencyWeight +
      groupBoost * prefs.groupBoostWeight
    );
  }

  function summary(rawLearned) {
    var learned = normalizeLearned(rawLearned);
    return {
      hosts: Object.keys(learned.hostRules).length,
      keywords: Object.keys(learned.keywordRules).length,
      groups: Object.keys(learned.groupStats).length,
      rankPrefs: learned.rankPrefs
    };
  }

  return {
    emptyLearned: emptyLearned,
    normalizeLearned: normalizeLearned,
    hostOf: hostOf,
    rootDomainOf: rootDomainOf,
    tokenize: tokenize,
    suggestForSite: suggestForSite,
    learnFromSite: learnFromSite,
    learnFromSites: learnFromSites,
    learnFromOpen: learnFromOpen,
    applyToSite: applyToSite,
    applyToAll: applyToAll,
    computeScore: computeScore,
    summary: summary
  };
});

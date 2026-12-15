// Suggests which Known Player a replay name might belong to, from the text of the names alone.
// It only ranks candidates; linking a name is always the user's decision.
(() => {
  const lookalikes = {
    '0': 'o', '1': 'i', 'l': 'i', '|': 'i', '!': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '8': 'b',
    'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'ё': 'e'
  };
  const plain = value => String(value || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').normalize('NFKC').toLocaleLowerCase().replace(/̇/g, '').trim();
  // Clan tags such as "[kS]aaaa", "pSi.Grast", "BG2-Grast", "WFU_ab", "pSi | Grast" or "Grast[kS]" are not part of the person's name.
  function stripTag(value) {
    let text = plain(value);
    const tries = [/^\[[^\]]{1,8}\]\s*/, /^\([^)]{1,8}\)\s*/, /^[a-z0-9]{1,5}\s*[|.:_\-]\s*/, /^[a-z0-9]{1,5}\s+[|il]\s+/, /\s*\[[^\]]{1,8}\]$/, /\s*\([^)]{1,8}\)$/, /\s*[|_\-][a-z0-9]{1,4}$/];
    for (const pattern of tries) {
      const next = text.replace(pattern, '');
      if (next !== text && next.replace(/[^\p{L}\p{N}]/gu, '').length >= 3) { text = next; break; }
    }
    return text;
  }
  const fold = text => Array.from(text.replace(/[^\p{L}\p{N}|!@$]/gu, ''), char => lookalikes[char] || char).join('');
  const core = value => fold(stripTag(value));
  const bare = value => fold(plain(value));

  function distance(a, b, limit) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        const value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        row[j] = value; if (value < best) best = value;
      }
      if (best > limit) return limit + 1;
      previous = row;
    }
    return previous[b.length];
  }

  /** How alike two names are: { score 0..1, reason } or null. Only names of 3+ characters are compared. */
  function compare(name, other) {
    const a = core(name), b = core(other);
    if (a.length < 3 || b.length < 3) return null;
    if (bare(name) === bare(other)) return { score: 1, reason: 'Same name' };
    if (a === b) return { score: 0.95, reason: 'Same name apart from a clan tag or look-alike characters' };
    const shorter = a.length <= b.length ? a : b, longer = a.length <= b.length ? b : a;
    // A short name inside a much longer one (e.g. "inso" in "jinjinsooo") is coincidence, not a variant.
    if (shorter.length >= 5 && shorter.length / longer.length >= 0.6 && longer.includes(shorter)) return { score: 0.82, reason: 'One name contains the other' };
    const limit = Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.25));
    const edits = distance(a, b, limit);
    if (edits <= limit) return { score: Math.max(0.6, 1 - edits / Math.max(a.length, b.length)), reason: edits === 1 ? 'Differs by one character' : 'Very similar spelling' };
    return null;
  }

  /** Ranks players for one replay name. `players` are Known Players; returns up to `max` of { player, score, reason, via }. */
  function suggest(name, players, { max = 4, exclude = [] } = {}) {
    const skip = new Set(exclude);
    const found = [];
    for (const player of players) {
      if (skip.has(player.id)) continue;
      let best = null;
      for (const candidate of [player.nickname, ...player.names]) {
        const result = compare(name, candidate);
        if (result && (!best || result.score > best.score)) best = { ...result, via: candidate };
      }
      if (best && best.score >= 0.6) found.push({ player, ...best });
    }
    found.sort((x, y) => y.score - x.score || x.player.nickname.localeCompare(y.player.nickname));
    return found.slice(0, max);
  }

  globalThis.KnownMatching = { suggest, compare, core };
})();

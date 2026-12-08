/* Counter Culture kitchen tracker: pure logic (maths, steps, fields, voice parsing). No browser needed, so it can be tested in Node. */
(function (root) {
  'use strict';

  /* ---------- recipe maths (all in code, never AI) ---------- */
  const R = { brine: 0.30, sugar: 0.03, vinegar: 0.10, xanthan: 0.0015, salt: 0.02, starchMin: 0.1, starchMax: 5, starchDefault: 2.0, xanthanPctDefault: 0.15, xanthanMin: 0.01, xanthanMax: 1 };

  function calcSauce(pulp, starchPct, xanthanPct) {
    pulp = Number(pulp);
    if (!isFinite(pulp) || pulp <= 0) return null;
    const sp = (starchPct == null) ? R.starchDefault : Number(starchPct);
    const brine = pulp * R.brine;
    const sugar = pulp * R.sugar;
    const vinegar = (pulp + brine + sugar) * R.vinegar;
    const subtotal = pulp + brine + sugar + vinegar;
    const starch = subtotal * sp / 100;
    const xp = (xanthanPct == null) ? R.xanthanPctDefault : Number(xanthanPct);
    const xanthan = subtotal * xp / 100;
    return { pulp, brine, sugar, vinegar, subtotal, starchPct: sp, starch, xanthanPct: xp, xanthan };
  }
  function calcSalt(totalWeight) {
    totalWeight = Number(totalWeight);
    if (!isFinite(totalWeight) || totalWeight <= 0) return null;
    return { total: totalWeight, salt: totalWeight * R.salt };
  }
  // 133.3 stays 133, 29.26 becomes 29.3, 2.19 becomes 2.2 (scale reads 0.1 g)
  function fmtG(x) { return x >= 100 ? String(Math.round(x)) : (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, ''); }

  /* ---------- readings that can be logged ---------- */
  // kind: num | time. warn(v) returns a message when outside the limit in the recipe note.
  const FIELDS = [
    { key: 'ferment_ph',   label: 'Ferment pH',        unit: '',   kind: 'num', say: 'ferment p H', alias: ['ferment ph', 'fermented ph', 'ferment p h'], warn: v => v > 4.0 ? 'Above 4.0. Do not use this ferment.' : (v < 3.0 ? 'Very low, check the reading.' : '') },
    { key: 'ferment_days', label: 'Ferment days',      unit: 'days', kind: 'num', say: 'ferment days', alias: ['ferment days', 'days fermented', 'ferment day'] },
    { key: 'pulp_g',       label: 'Pulp weighed',      unit: 'g',  kind: 'num', say: 'pulp', alias: ['pulp'] },
    { key: 'brine_g',      label: 'Brine weighed',     unit: 'g',  kind: 'num', say: 'brine', alias: ['brine'] },
    { key: 'sugar_g',      label: 'Sugar weighed',     unit: 'g',  kind: 'num', say: 'sugar', alias: ['sugar'] },
    { key: 'vinegar_g',    label: 'Vinegar weighed',   unit: 'g',  kind: 'num', say: 'vinegar', alias: ['vinegar'] },
    { key: 'starch_g',     label: 'Starch weighed',    unit: 'g',  kind: 'num', say: 'starch', alias: ['starch'] },
    { key: 'xanthan_g',    label: 'Xanthan weighed',   unit: 'g',  kind: 'num', say: 'xanthan', alias: ['xanthan', 'xanthan gum'] },
    { key: 'starch_pct',   label: 'Starch %',          unit: '%',  kind: 'num', say: 'starch percent', alias: ['starch percent', 'starch percentage', 'starch per cent'] },
    { key: 'xanthan_pct', label: 'Xanthan %',         unit: '%',  kind: 'num', say: 'xanthan percent', alias: ['xanthan percent', 'xanthan percentage'] },
    { key: 'jar_boil_start', label: 'Jar boil start',  unit: '',   kind: 'time', say: 'jar boil start', alias: ['jar boil start', 'boil start', 'jars boiling'] },
    { key: 'jar_boil_min', label: 'Jars boiled',       unit: 'min', kind: 'num', say: 'jar boil minutes', alias: ['jar boil minutes', 'boil minutes', 'jars boiled'], warn: v => v < 10 ? 'Under 10 minutes. Boil the jars 10 minutes.' : '' },
    { key: 'cook_max_c',   label: 'Max cook temp',     unit: '°C', kind: 'num', say: 'max cook temperature', alias: ['max temp', 'max temperature', 'cook temp', 'cook temperature', 'maximum temperature', 'peak temperature'], warn: v => (v < 90 ? 'Below 90. Keep heating.' : (v > 95 ? 'Above 95. Turn the heat down.' : '')) },
    { key: 'hold_min',     label: 'Hold time',         unit: 'min', kind: 'num', say: 'hold minutes', alias: ['hold minutes', 'hold time', 'held for', 'hold'], warn: v => v < 5 ? 'Under 5 minutes. Hold longer.' : '' },
    { key: 'final_ph',     label: 'Final pH',          unit: '',   kind: 'num', say: 'final p H', alias: ['final ph', 'finished ph', 'final p h', 'sauce ph'], warn: v => v > 4.2 ? 'Above 4.2. Do not sell. Needs more acid or a review.' : (v < 3.0 ? 'Very low, check the reading.' : '') },
    { key: 'fill_c',       label: 'Fill temp',         unit: '°C', kind: 'num', say: 'fill temperature', alias: ['fill temp', 'fill temperature', 'filling temperature', 'filling temp'], warn: v => v < 85 ? 'Below 85. Reheat before filling.' : '' },
    { key: 'invert_min',   label: 'Inverted',          unit: 'min', kind: 'num', say: 'inverted minutes', alias: ['inverted minutes', 'invert minutes', 'inverted for', 'inverted'], warn: v => (v < 3 ? 'Under 3 minutes.' : '') },
    { key: 'jars_filled',  label: 'Jars filled',       unit: '',   kind: 'num', say: 'jars filled', alias: ['jars filled', 'jar count', 'filled jars'] },
    { key: 'jars_sealed',  label: 'Jars sealed OK',    unit: '',   kind: 'num', say: 'jars sealed', alias: ['jars sealed', 'sealed jars', 'sealed', 'seals passed', 'passed'] },
    { key: 'jars_rejected', label: 'Jars rejected',    unit: '',   kind: 'num', say: 'jars rejected', alias: ['jars rejected', 'rejected jars', 'rejected', 'failed jars', 'failed'] },
    { key: 'plate_cm',     label: 'Plate test',        unit: 'cm', kind: 'num', say: 'plate test', alias: ['plate test', 'plate', 'spread'] },
  ];
  const FIELD = {}; FIELDS.forEach(f => FIELD[f.key] = f);

  /* ---------- process steps ---------- */
  // timer: {name, min} offered as a big button on that step. log: field keys offered on that step.
  const STEPS = [
    { id: 'ready', title: 'Before you start', text: 'Check the pH meter is calibrated. Kitchen, equipment and jars cleaned. You are well. Then say next.', log: [] },
    { id: 'fermph', title: 'Check ferment pH', text: 'Check the ferment pH. It should be 3.5 to 3.8. Do not use it if it is above 4.0.', log: ['ferment_ph', 'ferment_days'] },
    { id: 'weigh', title: 'Weigh the pulp', text: 'Remove the bay leaves and sieve out some seeds. Weigh the fermented pulp, then say or enter the weight.', log: ['pulp_g'], needsPulp: true },
    { id: 'amounts', title: 'Weigh the rest', text: null /* built from the amounts */, log: ['brine_g', 'sugar_g', 'vinegar_g', 'starch_g', 'xanthan_g'], amounts: true },
    { id: 'jars', title: 'Boil the jars', text: 'Jars upright in the big pot, water 2.5 centimetres over the tops. Start the timer once the water is at a rolling boil. 10 minutes. Then keep the jars hot on low.', timer: { name: 'Jar boil', min: 10, logStart: 'jar_boil_start' }, log: ['jar_boil_start', 'jar_boil_min'] },
    { id: 'drymix', title: 'Dry-mix', text: 'Dry-mix the starch, xanthan and sugar with a fork or whisk until there are no white streaks.', log: [] },
    { id: 'blend', title: 'Blend', text: 'Blend the pulp, brine and vinegar in the Vitamix on low to medium. Pour the dry mix in slowly. Blend 30 to 60 seconds.', timer: { name: 'Blend', min: 1 }, log: [] },
    { id: 'heat', title: 'Heat', text: 'Heavy pot on medium, stirring all the time. Drop to low to medium once it thickens, around 70 to 80 degrees. Scrape the bottom.', log: [] },
    { id: 'hold', title: 'Hold at 90 to 95', text: 'Get to 90 to 95 degrees. Then start the hold timer. Hold 5 to 10 minutes until glossy and no longer thickening. Do not blend at high speed afterwards.', timer: { name: 'Hold', min: 8 }, log: ['cook_max_c', 'hold_min'] },
    { id: 'finalph', title: 'Final pH', text: 'Measure the final pH. It must be 4.2 or lower.', log: ['final_ph', 'plate_cm'] },
    { id: 'fill', title: 'Fill and cap', text: 'Lids in just-off-boil water. Sauce must be 85 degrees or above. Fill one jar at a time, 1 centimetre headspace. Wipe the rim, cap straight away, hand-tight.', log: ['fill_c', 'jars_filled'] },
    { id: 'invert', title: 'Invert', text: 'Turn the jars upside down for 3 to 5 minutes, then upright. Cool at room temperature, no fan, no water bath, for 12 to 24 hours.', timer: { name: 'Invert', min: 4 }, log: ['invert_min'] },
    { id: 'seals', title: 'Check the seals (next day)', text: 'When cool, the lid centre should be pulled down and not click. Failed jars go in the fridge or are thrown out, not sold. Log how many passed and failed.', log: ['jars_sealed', 'jars_rejected'] },
    { id: 'done', title: 'Batch done', text: 'Batch done. Label the jars with the lot number and best before. Keep 2 retained jars.', log: [] },
  ];

  /* ---------- number words, so "three point seven" works as well as "3.7" ---------- */
  const ONES = { zero: 0, oh: 0, o: 0, one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  function wordsToDigits(s) {
    const t = String(s).toLowerCase().replace(/(\d),(\d{3})/g, '$1$2').replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    const out = []; let i = 0;
    const isNumWord = w => w in ONES || w in TENS || w === 'hundred' || w === 'thousand' || w === 'point' || w === 'and';
    while (i < t.length) {
      if (!(t[i] in ONES || t[i] in TENS) || (t[i] === 'to' || t[i] === 'too' || t[i] === 'for' || t[i] === 'o' || t[i] === 'oh')) {
        // ambiguous words (to/for/oh) only count as numbers when next to a number word or "point"
        const next = t[i + 1], prev = t[i - 1];
        const amb = (t[i] === 'to' || t[i] === 'too' || t[i] === 'for' || t[i] === 'o' || t[i] === 'oh');
        if (!(amb && ((next === 'point') || (prev === 'point')))) { out.push(t[i]); i++; continue; }
      }
      let j = i, total = 0, cur = 0, any = false, decimals = null;
      while (j < t.length && isNumWord(t[j])) {
        const w = t[j];
        if (w === 'point') { decimals = ''; j++; while (j < t.length && (t[j] in ONES) && ONES[t[j]] < 10) { decimals += ONES[t[j]]; j++; } break; }
        if (w === 'and') { if (any && t[j + 1] && (t[j + 1] in ONES || t[j + 1] in TENS)) { j++; continue; } break; }
        if (w in ONES) { cur += ONES[w]; any = true; }
        else if (w in TENS) { cur += TENS[w]; any = true; }
        else if (w === 'hundred') { cur = (cur || 1) * 100; any = true; }
        else if (w === 'thousand') { total += (cur || 1) * 1000; cur = 0; any = true; }
        j++;
      }
      const n = total + cur;
      out.push(decimals != null ? (any ? String(n) : '0') + '.' + decimals : String(n));
      i = j;
    }
    return out.join(' ');
  }

  /* ---------- voice commands ---------- */
  // Returns {cmd, ...} or null. text is what the recogniser heard. ctx = {stepFields: [keys]} for plain "ph 3.7".
  function norm(s) {
    s = wordsToDigits(String(s || '').toLowerCase()).replace(/(\d+) point (\d+)/g, '$1.$2');
    return s.replace(/[.,!?]+$/g, '').replace(/\bp\.?\s?h\b/g, 'ph').replace(/\bdegrees?( celsius| c)?\b/g, ' ').replace(/\bpercent\b|\bper cent\b|%/g, ' percent').replace(/\bgrams?\b|\bgrammes?\b|\bg\b/g, ' ').replace(/\bminutes?\b|\bmins?\b/g, ' minutes').replace(/\bseconds?\b|\bsecs?\b/g, ' seconds').replace(/\s+/g, ' ').trim();
  }
  function lastNumber(s) { const m = s.match(/-?\d+(?:\.\d+)?/g); return m ? parseFloat(m[m.length - 1]) : null; }

  function parseCommand(raw, ctx) {
    ctx = ctx || {};
    const s = norm(raw);
    if (!s) return null;
    const has = re => re.test(s);

    if (has(/^(stop|silence|quiet|dismiss|ok|okay|enough)( the)?( alarm| timer| beeping)?$/) || has(/\b(stop|silence|dismiss) (the )?alarm\b/)) return { cmd: 'stopAlarm' };
    if (has(/^(next|next step|go next|continue|done|go on)$/)) return { cmd: 'next' };
    if (has(/^(back|go back|previous|last step|previous step|step back)$/)) return { cmd: 'back' };
    if (has(/^(repeat|say again|again|repeat that|say that again|what was that|read( it)? again|repeat step)$/)) return { cmd: 'repeat' };
    if (has(/^(undo|undo that|undo last|scratch that|cancel that)$/)) return { cmd: 'undo' };
    if (has(/\b(read|say|tell me|what are)\b.*\b(amounts?|ingredients?|weights?|numbers?|quantities)\b/) || has(/^amounts?$/)) return { cmd: 'amounts' };
    if (has(/^(what|which) (is|was) (the )?(step|current step)/) || has(/^where (am i|are we)$/)) return { cmd: 'repeat' };
    if (has(/\b(list|what|which|how long)\b.*\btimers?\b/) || has(/^(timers?|time left|how much time( left)?)$/)) return { cmd: 'timers' };

    if (has(/^(start|begin) (the )?(step )?timer$/) || has(/^(start|begin) (the )?(hold|jar|jars|blend|invert)( timer)?$/)) return { cmd: 'stepTimer', name: (s.match(/(hold|jar|blend|invert)/) || [])[1] || '' };
    // timers: "timer 8 minutes", "start hold timer 8 minutes", "8 minute timer", "set a timer for 90 seconds called rice"
    const stopT = s.match(/^(?:stop|cancel|clear|delete|remove) (?:the )?(.*?)\s*timer$/) || s.match(/^(?:stop|cancel|clear) (?:the )?timer (.+)$/);
    if (stopT) return { cmd: 'stopTimer', name: (stopT[1] || '').trim() };
    if (/\btimer\b/.test(s) && /\b(start|set|begin|new|run)\b|\d/.test(s)) {
      let sec = 0, m;
      if ((m = s.match(/(\d+(?:\.\d+)?) hours?/))) sec += parseFloat(m[1]) * 3600;
      if ((m = s.match(/(\d+(?:\.\d+)?) minutes?/))) sec += parseFloat(m[1]) * 60;
      if ((m = s.match(/(\d+(?:\.\d+)?) seconds?/))) sec += parseFloat(m[1]);
      if (!sec && (m = s.match(/(\d+(?:\.\d+)?)/))) sec = parseFloat(m[1]) * 60;   // bare number = minutes
      if (!sec) return { cmd: 'timerNoTime' };
      let name = s.replace(/\b(start|set|begin|new|run|a|the|for|timer|called|named|please|an)\b/g, ' ').replace(/\d+(?:\.\d+)?/g, ' ').replace(/\b(hours?|minutes?|seconds?)\b/g, ' ').replace(/\s+/g, ' ').trim();
      return { cmd: 'startTimer', name: name, seconds: Math.round(sec) };
    }

    // sauce amounts: "pulp 1200", "set pulp to 1200 grams", "pulp is 1.2 kilos"
    let m = s.match(/(\d+(?:\.\d+)?) (?:kilos?|kilograms?|kg)/);
    if (m && /\bpulp\b/.test(s)) return { cmd: 'setPulp', value: parseFloat(m[1]) * 1000 };
    if (/^(?:set |enter |the |weigh |weighed )*pulp\b/.test(s) && !/\b(weighed|log)\b.*\b(brine|sugar|vinegar)\b/.test(s)) {
      const v = lastNumber(s); if (v != null) return { cmd: 'setPulp', value: v };
    }
    m = s.match(/^(?:set |change |make |use )?(starch|xanthan)(?: gum)? (?:percent )?(?:to |at |is )?(\d+(?:\.\d+)?)(?: percent)?$/);
    if (m && /percent/.test(s)) return { cmd: m[1] === 'starch' ? 'setStarch' : 'setXanthan', value: parseFloat(m[2]) };
    if (/^salt (?:for )?\d+/.test(s) || /^ferment weight \d+/.test(s) || /^how much salt\b/.test(s)) { const v = lastNumber(s); return v != null ? { cmd: 'salt', value: v } : { cmd: 'saltNoValue' }; }

    // logging: "log final ph 4.1", "fill temp 88", "jars filled 24", plain "ph 3.7" (uses the step's field)
    const body = s.replace(/^(?:log|record|enter|save|note|write down|add)\s+/, '').replace(/\b(is|was|to|at|of|equals|=)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const num = lastNumber(body);
    if (num != null) {
      // timed fields take no number
      const cand = [];
      FIELDS.forEach(f => f.alias.forEach(a => { if (body.indexOf(a) >= 0) cand.push({ f, a }); }));
      cand.sort((x, y) => y.a.length - x.a.length);
      if (cand.length) return { cmd: 'log', key: cand[0].f.key, value: num };
      const sf = (ctx.stepFields || []).map(k => FIELD[k]).filter(Boolean);
      const pick = fn => sf.find(fn);
      if (/\bph\b/.test(body)) { const f = pick(f => /_ph$/.test(f.key)); if (f) return { cmd: 'log', key: f.key, value: num }; return { cmd: 'logAmbiguous', value: num, what: 'pH' }; }
      if (/\b(temp|temperature)\b/.test(body)) { const f = pick(f => /_c$/.test(f.key)); if (f) return { cmd: 'log', key: f.key, value: num }; return { cmd: 'logAmbiguous', value: num, what: 'temperature' }; }
      if (/\b(jars?)\b/.test(body)) { const f = pick(f => /^jars_/.test(f.key)); if (f) return { cmd: 'log', key: f.key, value: num }; return { cmd: 'logAmbiguous', value: num, what: 'jar count' }; }
      if (/\b(minutes)\b/.test(body)) { const f = pick(f => /_min$/.test(f.key)); if (f) return { cmd: 'log', key: f.key, value: num }; }
    }
    // time stamps: "log boil start", "jars boiling now"
    for (const f of FIELDS) if (f.kind === 'time' && f.alias.some(a => s.indexOf(a) >= 0) && /^(log|record|note|mark|start|now)/.test(s)) return { cmd: 'logTime', key: f.key };
    if (has(/^(help|what can i say|commands)$/)) return { cmd: 'help' };
    return null;
  }

  function fmtClock(sec) { sec = Math.max(0, Math.ceil(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); }
  function sayDuration(sec) { sec = Math.max(0, Math.round(sec)); const m = Math.floor(sec / 60), s = sec % 60; const p = []; if (m) p.push(m + (m === 1 ? ' minute' : ' minutes')); if (s) p.push(s + (s === 1 ? ' second' : ' seconds')); return p.join(' ') || '0 seconds'; }

  /* Text for speech: pH is spelled so it isn't read as "pee-aitch" oddly; digits stay as digits (the voice reads them as numbers). */
  function sayAmounts(c) {
    if (!c) return 'Enter the pulp weight first.';
    return 'Pulp ' + fmtG(c.pulp) + ' grams. Brine ' + fmtG(c.brine) + '. Sugar ' + fmtG(c.sugar) + '. Vinegar ' + fmtG(c.vinegar) +
      '. Subtotal ' + fmtG(c.subtotal) + '. Starch at ' + c.starchPct + ' percent, ' + fmtG(c.starch) + ' grams. Xanthan at ' + c.xanthanPct + ' percent, ' + fmtG(c.xanthan) + ' grams.';
  }

  const API = { R, calcSauce, calcSalt, fmtG, FIELDS, FIELD, STEPS, wordsToDigits, norm, parseCommand, fmtClock, sayDuration, sayAmounts };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.KC = API;
})(typeof self !== 'undefined' ? self : this);

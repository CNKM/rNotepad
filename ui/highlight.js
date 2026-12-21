/* rNotepad syntax highlighter — self-contained, no dependencies.
   Exposes window.__hl = {
     langForPath(path), highlight(text, lang),
     window(text, lang, lineStarts, startLine, endLine) -> { html, startLine },
     invalidateFrom(offset), resetCache()
   }. */
(function () {
  'use strict';

  var MAX_LEN = 400000; // kept for reference; the app renders windows for big files

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function span(cls, text) {
    return '<span class="hl-' + cls + '">' + esc(text) + '</span>';
  }
  var NULL_OUT = { push: function () {} };
  function emit(out, cls, text) {
    if (!text) return;
    if (cls) out.push(span(cls, text));
    else out.push(esc(text));
  }
  function set(s) {
    var o = {}, a = s.split(/\s+/);
    for (var i = 0; i < a.length; i++) if (a[i]) o[a[i]] = 1;
    return o;
  }

  // ---------- windowed rendering support ----------
  // Clean boundaries are positions where a scanner sits between tokens (never inside
  // a comment/string). A window render starts at the nearest clean boundary before the
  // requested line, so multi-line comments/strings that start earlier stay correct.
  var cleanState = { lineStart: true, depth: 0, declStart: true };
  var cleanPts = [{ pos: 0, lineStart: true, depth: 0, declStart: true }];
  var cleanLang = null; // checkpoints are only valid for the language they were computed for
  var CHUNK = 100000;

  // ---------- generic code scanner ----------
  var RE_NUM = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)(?:usize|isize|[iu](?:8|16|32|64|128)|f(?:32|64)|[uUlLfFdD]+)?/y;
  var RE_IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/y;
  var REGEX_PREV = '=(,:[!&|?{};+-*%^~<>';
  var REGEX_KW = set('return typeof instanceof in of new delete void throw case do else yield await');

  function scanRegex(src, i) {
    var n = src.length, j = i + 1, inClass = false;
    while (j < n) {
      var c = src.charAt(j);
      if (c === '\\') { j += 2; continue; }
      if (c === '\n') return -1;
      if (inClass) { if (c === ']') inClass = false; }
      else if (c === '[') inClass = true;
      else if (c === '/') {
        j++;
        while (j < n && /[a-z]/i.test(src.charAt(j))) j++;
        return j;
      }
      j++;
    }
    return -1;
  }

  function scanCode(src, cfg, out, stop, initLineStart) {
    out = out || NULL_OUT;
    if (stop === undefined) stop = Infinity;
    var i = 0, n = src.length, lastClean = 0;
    var lineStart = initLineStart === undefined ? true : !!initLineStart;
    var afterDot = false, lastSig = '', lastWord = '', declNext = null;
    var strings = cfg.strings || [];
    var ci = !!cfg.ci;
    for (;;) {
      if (i <= stop) { lastClean = i; cleanState.lineStart = lineStart; }
      if (i >= stop || i >= n) break;
      var ch = src.charAt(i);
      if (ch === '\n') { out.push('\n'); i++; lineStart = true; lastSig = ''; afterDot = false; lastWord = ''; continue; }
      if (ch === ' ' || ch === '\t' || ch === '\r') {
        var j = i + 1;
        while (j < n) { var cj = src.charAt(j); if (cj === ' ' || cj === '\t' || cj === '\r') j++; else break; }
        out.push(src.slice(i, j)); i = j; continue;
      }
      // block comments
      if (cfg.block) {
        var hit = false;
        for (var b = 0; b < cfg.block.length; b++) {
          if (src.startsWith(cfg.block[b][0], i)) {
            var cl = src.indexOf(cfg.block[b][1], i + cfg.block[b][0].length);
            var e = cl < 0 ? n : cl + cfg.block[b][1].length;
            emit(out, 'c', src.slice(i, e));
            i = e; hit = true; break;
          }
        }
        if (hit) { lineStart = false; afterDot = false; continue; }
      }
      // line comments
      if (cfg.line) {
        var hit2 = false;
        for (var l = 0; l < cfg.line.length; l++) {
          var tok = cfg.line[l];
          if (src.startsWith(tok, i)) {
            if (cfg.lineWs && !lineStart && !/\s/.test(src.charAt(i - 1))) continue;
            var e2 = src.indexOf('\n', i); if (e2 < 0) e2 = n;
            emit(out, 'c', src.slice(i, e2));
            i = e2; hit2 = true; break;
          }
        }
        if (hit2) continue;
      }
      // preprocessor line (#include ...)
      if (cfg.preproc && ch === '#' && lineStart) {
        var e3 = src.indexOf('\n', i); if (e3 < 0) e3 = n;
        emit(out, 'm', src.slice(i, e3));
        i = e3; lineStart = false; continue;
      }
      // decorators / annotations
      if (cfg.at && ch === '@') {
        RE_IDENT.lastIndex = i + 1;
        var am = RE_IDENT.exec(src);
        if (am) {
          emit(out, 'm', src.slice(i, i + 1 + am[0].length));
          i += 1 + am[0].length; lineStart = false; continue;
        }
      }
      // $ variables (PowerShell)
      if (cfg.dollar && ch === '$') {
        var k = i + 1, ck = src.charAt(k);
        if (ck === '{') { var ke = src.indexOf('}', k); k = ke < 0 ? n : ke + 1; }
        else if (/[A-Za-z0-9_:]/.test(ck)) { while (k < n && /[A-Za-z0-9_:]/.test(src.charAt(k))) k++; }
        else k = i + 1;
        emit(out, 'v', src.slice(i, k));
        i = k; lineStart = false; lastSig = 'x'; continue;
      }
      // %VAR% (batch)
      if (cfg.percent && ch === '%') {
        var pe = src.indexOf('%', i + 1);
        if (pe > i + 1 && pe - i < 80 && !/\s/.test(src.slice(i + 1, pe))) {
          emit(out, 'v', src.slice(i, pe + 1));
          i = pe + 1; lineStart = false; continue;
        }
      }
      // strings
      var sHit = false;
      for (var s = 0; s < strings.length; s++) {
        var q = strings[s];
        if (src.startsWith(q.q, i)) {
          var j2 = i + q.q.length;
          while (j2 < n) {
            var c2 = src.charAt(j2);
            if (q.esc && c2 === '\\') { j2 += 2; continue; }
            if (src.startsWith(q.q, j2)) { j2 += q.q.length; break; }
            if (c2 === '\n' && !q.ml) break;
            j2++;
          }
          emit(out, 's', src.slice(i, j2));
          i = j2; sHit = true; break;
        }
      }
      if (sHit) { lineStart = false; lastSig = '"'; afterDot = false; declNext = null; continue; }
      // rust char literal / lifetime
      if (cfg.lifetime && ch === "'") {
        var lm = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 40));
        if (lm) {
          var lend = i + lm[0].length;
          if (src.charAt(lend) === "'") { emit(out, 's', src.slice(i, lend + 1)); i = lend + 1; }
          else { emit(out, 't', lm[0]); i = lend; }
          lineStart = false; afterDot = false; continue;
        }
        var esc2 = /^'\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)'/.exec(src.slice(i, i + 16));
        if (esc2) { emit(out, 's', esc2[0]); i += esc2[0].length; lineStart = false; continue; }
        var one = /^'[^'\n]'/.exec(src.slice(i, i + 6));
        if (one) { emit(out, 's', one[0]); i += one[0].length; lineStart = false; continue; }
      }
      // JS regex literal
      if (cfg.regex && ch === '/' && src.charAt(i + 1) !== '/' && src.charAt(i + 1) !== '*') {
        if (lastSig === '' || REGEX_PREV.indexOf(lastSig) >= 0 || REGEX_KW[lastWord]) {
          var rend = scanRegex(src, i);
          if (rend > 0) {
            emit(out, 's', src.slice(i, rend));
            i = rend; lineStart = false; lastSig = 'r'; lastWord = ''; afterDot = false; continue;
          }
        }
      }
      // numbers
      if ((ch >= '0' && ch <= '9') || (ch === '.' && src.charAt(i + 1) >= '0' && src.charAt(i + 1) <= '9' && !afterDot)) {
        RE_NUM.lastIndex = i;
        var nm = RE_NUM.exec(src);
        if (nm) {
          emit(out, 'n', nm[0]);
          i += nm[0].length; lineStart = false; lastSig = '0'; lastWord = ''; afterDot = false; declNext = null; continue;
        }
      }
      // identifiers / keywords
      RE_IDENT.lastIndex = i;
      var im = RE_IDENT.exec(src);
      if (im) {
        var w = im[0], wl = ci ? w.toUpperCase() : w, cls = null;
        if (!afterDot) {
          if (cfg.kw && cfg.kw[wl]) cls = 'k';
          else if (cfg.lit && cfg.lit[wl]) cls = 'l';
          else if (cfg.typ && cfg.typ[wl]) cls = 't';
        }
        if (!cls && cfg.cmdlet && w.indexOf('-') > 0) cls = 'f';
        var end = i + w.length;
        var nx = src.charAt(end);
        if (!cls) {
          if (declNext) cls = declNext;
          else if (cfg.macros && nx === '!') cls = 'f';
          else if (cfg.func && nx === '(') cls = 'f';
        }
        if (!cls && cfg.func) {
          var t = end;
          while (t < n && (src.charAt(t) === ' ' || src.charAt(t) === '\t')) t++;
          if (src.charAt(t) === '(') cls = 'f';
        }
        emit(out, cls, w);
        declNext = (!afterDot && cfg.decl && cfg.decl[wl]) ? cfg.decl[wl] : null;
        lastWord = w; lastSig = 'a'; afterDot = false; lineStart = false; i = end;
        continue;
      }
      // punctuation / operators
      if (ch === '.') afterDot = true; else afterDot = false;
      if (ch === '(' || ch === ')' || ch === ';' || ch === '{' || ch === '}' || ch === ',') declNext = null;
      if (ch !== ')' && ch !== ']') lastSig = ch;
      if (ch === ';' || ch === '{' || ch === '}' || ch === '(' || ch === ',') lastWord = '';
      out.push(esc(ch));
      i++;
      lineStart = false;
    }
    return lastClean;
  }

  // ---------- markup (html / xml) ----------
  var RE_TAG = /^<\/?([A-Za-z][A-Za-z0-9:_.-]*)/;

  function scanMarkup(src, html, out, stop) {
    out = out || NULL_OUT;
    if (stop === undefined) stop = Infinity;
    var i = 0, n = src.length, lastClean = 0;
    for (;;) {
      if (i <= stop) lastClean = i;
      if (i >= stop || i >= n) break;
      var lt = src.indexOf('<', i);
      if (lt < 0) { out.push(esc(src.slice(i))); break; }
      if (stop < lt) { lastClean = stop; break; } // inside a plain-text run: any position is clean
      if (lt <= stop) lastClean = lt;
      if (lt > i) out.push(esc(src.slice(i, lt)));
      if (src.startsWith('<!--', lt)) {
        var ce = src.indexOf('-->', lt + 4);
        var cend = ce < 0 ? n : ce + 3;
        emit(out, 'c', src.slice(lt, cend));
        i = cend; continue;
      }
      if (src.startsWith('<![CDATA[', lt)) {
        var de = src.indexOf(']]>', lt + 9);
        var dend = de < 0 ? n : de + 3;
        emit(out, 's', src.slice(lt, dend));
        i = dend; continue;
      }
      if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
        var pe = src.indexOf('>', lt);
        var pend = pe < 0 ? n : pe + 1;
        emit(out, 'm', src.slice(lt, pend));
        i = pend; continue;
      }
      var rest = src.slice(lt, lt + 120);
      var tm = RE_TAG.exec(rest);
      if (!tm) { out.push('&lt;'); i = lt + 1; continue; }
      var closing = rest.charAt(1) === '/';
      var tagName = tm[1];
      out.push(closing ? '&lt;/' : '&lt;');
      emit(out, 'g', tagName);
      var j = lt + tm[0].length;
      while (j < n) {
        var c = src.charAt(j);
        if (c === '>') { out.push('&gt;'); j++; break; }
        if (c === '/' && src.charAt(j + 1) === '>') { out.push('/&gt;'); j += 2; break; }
        if (c === '"' || c === "'") {
          var q = c, k = j + 1;
          while (k < n && src.charAt(k) !== q) k++;
          if (k < n) k++;
          emit(out, 's', src.slice(j, k));
          j = k; continue;
        }
        if (c === '=' || c === ' ' || c === '\t' || c === '\n' || c === '\r') { out.push(esc(c)); j++; continue; }
        if (/[A-Za-z_@:#.\-]/.test(c)) {
          var k2 = j;
          while (k2 < n && /[A-Za-z0-9_:.@\-]/.test(src.charAt(k2))) k2++;
          emit(out, 'v', src.slice(j, k2));
          j = k2; continue;
        }
        out.push(esc(c)); j++;
      }
      i = j;
      var lname = tagName.toLowerCase();
      if (html && !closing && (lname === 'script' || lname === 'style')) {
        var re = new RegExp('</' + lname + '\\b', 'i');
        var mm = re.exec(src.slice(i));
        var innerEnd = mm ? i + mm.index : n;
        if (stop < innerEnd) return lastClean; // window starts at the tag, not inside the script/style body
        if (innerEnd > i) {
          var inner = src.slice(i, innerEnd);
          if (lname === 'script') scanCode(inner, CFG.js, out); else scanCss(inner, out);
        }
        i = innerEnd;
      }
    }
    return lastClean;
  }

  // ---------- css ----------
  function scanCss(src, out, stop, initDepth, initDecl) {
    out = out || NULL_OUT;
    if (stop === undefined) stop = Infinity;
    var i = 0, n = src.length, lastClean = 0;
    var depth = initDepth || 0;
    var declStart = initDecl === undefined ? true : !!initDecl;
    for (;;) {
      if (i <= stop) { lastClean = i; cleanState.depth = depth; cleanState.declStart = declStart; }
      if (i >= stop || i >= n) break;
      var ch = src.charAt(i);
      if (ch === '/' && src.charAt(i + 1) === '*') {
        var ce = src.indexOf('*/', i + 2);
        var cend = ce < 0 ? n : ce + 2;
        emit(out, 'c', src.slice(i, cend)); i = cend; continue;
      }
      if (ch === '"' || ch === "'") {
        var q = ch, j = i + 1;
        while (j < n) { var c = src.charAt(j); if (c === '\\') { j += 2; continue; } if (c === q) { j++; break; } if (c === '\n') break; j++; }
        emit(out, 's', src.slice(i, j)); i = j; continue;
      }
      if (ch === '{') { depth++; declStart = true; out.push('{'); i++; continue; }
      if (ch === '}') { depth = Math.max(0, depth - 1); declStart = true; out.push('}'); i++; continue; }
      if (ch === ';') { declStart = true; out.push(';'); i++; continue; }
      if (ch === '\n') { out.push('\n'); i++; continue; }
      if (ch === ' ' || ch === '\t' || ch === '\r') { out.push(ch); i++; continue; }
      // at-rule
      if (ch === '@') {
        var am = /^@[A-Za-z-]+/.exec(src.slice(i, i + 40));
        if (am) { emit(out, 'k', am[0]); i += am[0].length; continue; }
      }
      if (ch === '#' && /[0-9a-fA-F]/.test(src.charAt(i + 1))) {
        var hm = /^#[0-9a-fA-F]{3,8}\b/.exec(src.slice(i, i + 12));
        if (hm) { emit(out, 'n', hm[0]); i += hm[0].length; continue; }
      }
      if ((ch >= '0' && ch <= '9') || (ch === '.' && /[0-9]/.test(src.charAt(i + 1))) || (ch === '-' && /[0-9]/.test(src.charAt(i + 1)))) {
        var nm = /^-?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?(?:%|[a-zA-Z]+)?/.exec(src.slice(i, i + 30));
        if (nm) { emit(out, 'n', nm[0]); i += nm[0].length; declStart = false; continue; }
      }
      if (/[A-Za-z_-]/.test(ch)) {
        var wm = /^[A-Za-z_-][A-Za-z0-9_-]*/.exec(src.slice(i, i + 80));
        var w = wm[0], we = i + w.length;
        var t = we;
        while (t < n && (src.charAt(t) === ' ' || src.charAt(t) === '\t')) t++;
        if (depth > 0 && declStart && src.charAt(t) === ':') {
          emit(out, 'p', w); i = we; declStart = false; continue;
        }
        if (depth === 0) {
          emit(out, 'g', w); i = we; continue;
        }
        if (src.charAt(we) === '(') { emit(out, 'f', w); i = we; continue; }
        emit(out, 'l', w); i = we; declStart = false; continue;
      }
      if (ch === '.' && depth === 0) {
        var cm = /^\.[A-Za-z_-][A-Za-z0-9_-]*/.exec(src.slice(i, i + 80));
        if (cm) { emit(out, 't', cm[0]); i += cm[0].length; continue; }
      }
      if (ch === '#' && depth === 0) {
        var im = /^#[A-Za-z_-][A-Za-z0-9_-]*/.exec(src.slice(i, i + 80));
        if (im) { emit(out, 'l', im[0]); i += im[0].length; continue; }
      }
      if (ch === ':' && depth === 0) {
        var pm = /^::?[A-Za-z-]+/.exec(src.slice(i, i + 40));
        if (pm) { emit(out, 'k', pm[0]); i += pm[0].length; continue; }
      }
      out.push(esc(ch)); i++;
    }
    return lastClean;
  }

  // ---------- json ----------
  function scanJson(src) {
    var out = [], i = 0, n = src.length;
    while (i < n) {
      var ch = src.charAt(i);
      if (ch === '"') {
        var j = i + 1;
        while (j < n) { var c = src.charAt(j); if (c === '\\') { j += 2; continue; } if (c === '"') { j++; break; } j++; }
        var t = j;
        while (t < n && /\s/.test(src.charAt(t))) t++;
        if (src.charAt(t) === ':') emit(out, 'p', src.slice(i, j)); else emit(out, 's', src.slice(i, j));
        i = j; continue;
      }
      if (ch === '-' && src.charCodeAt(i + 1) >= 48 && src.charCodeAt(i + 1) <= 57) {
        // JSON numbers are unsigned tokens; a leading minus is part of the number.
        RE_NUM.lastIndex = i + 1;
        var nn = RE_NUM.exec(src);
        if (nn) { emit(out, 'n', '-' + nn[0]); i += 1 + nn[0].length; continue; }
      }
      if (/[0-9]/.test(ch)) {
        RE_NUM.lastIndex = i;
        var nm = RE_NUM.exec(src);
        if (nm) { emit(out, 'n', nm[0]); i += nm[0].length; continue; }
      }
      if (/[A-Za-z_]/.test(ch)) {
        RE_IDENT.lastIndex = i;
        var im = RE_IDENT.exec(src);
        if (im) { emit(out, 'l', im[0]); i += im[0].length; continue; }
      }
      out.push(esc(ch)); i++;
    }
    return out.join('');
  }

  // ---------- shared value scanner (ini / toml) ----------
  function scanValue(v) {
    var out = [], i = 0, n = v.length;
    while (i < n) {
      var c = v.charAt(i);
      if (c === '#' || c === ';') { emit(out, 'c', v.slice(i)); break; }
      if (c === '"' || c === "'") {
        var q = c, j = i + 1;
        while (j < n) { var cc = v.charAt(j); if (q === '"' && cc === '\\') { j += 2; continue; } if (cc === q) { j++; break; } j++; }
        emit(out, 's', v.slice(i, j)); i = j; continue;
      }
      if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(v.charAt(i + 1)))) {
        var dm = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/.exec(v.slice(i, i + 40));
        if (dm) { emit(out, 'n', dm[0]); i += dm[0].length; continue; }
        RE_NUM.lastIndex = i;
        var nm = RE_NUM.exec(v);
        if (nm) { emit(out, 'n', nm[0]); i += nm[0].length; continue; }
      }
      if (/[A-Za-z_]/.test(c)) {
        RE_IDENT.lastIndex = i;
        var im = RE_IDENT.exec(v);
        if (im) {
          var w = im[0];
          emit(out, /^(true|false|null|nan|inf)$/i.test(w) ? 'l' : null, w);
          i += w.length; continue;
        }
      }
      out.push(esc(c)); i++;
    }
    return out.join('');
  }

  // ---------- yaml ----------
  function splitComment(line, markers) {
    var q = null;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) { if (c === '\\' && q === '"') { i++; continue; } if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      for (var m = 0; m < markers.length; m++) {
        if (c === markers[m] && (i === 0 || /\s/.test(line.charAt(i - 1)))) return [line.slice(0, i), line.slice(i)];
      }
    }
    return [line, ''];
  }
  function yamlValue(v) {
    var out = [];
    var s = v.replace(/^\s+/, '');
    out.push(esc(v.slice(0, v.length - s.length)));
    if (!s) return out.join('');
    if (s.charAt(0) === '"' || s.charAt(0) === "'") {
      var q = s.charAt(0), j = 1;
      while (j < s.length) { var c = s.charAt(j); if (q === '"' && c === '\\') { j += 2; continue; } if (c === q) { j++; break; } j++; }
      emit(out, 's', s.slice(0, j)); out.push(esc(s.slice(j)));
      return out.join('');
    }
    var lm = /^(true|false|null|yes|no|on|off|~)(\s|$)/i.exec(s);
    if (lm) { emit(out, 'l', lm[1]); out.push(esc(s.slice(lm[1].length))); return out.join(''); }
    var am = /^[&*][^\s]+/.exec(s);
    if (am) { emit(out, 'v', am[0]); out.push(esc(s.slice(am[0].length))); return out.join(''); }
    if (/^[|>][+-]?\s*$/.test(s)) { emit(out, 'k', s); return out.join(''); }
    var nm = /^[+-]?(?:\d[\d_]*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?\b/.exec(s);
    if (nm) { emit(out, 'n', nm[0]); out.push(esc(s.slice(nm[0].length))); return out.join(''); }
    out.push(esc(s));
    return out.join('');
  }
  function scanYamlLine(line) {
    var t = line.replace(/^\s+/, '');
    if (!t) return line;
    if (t.charAt(0) === '#') return esc(line);
    if (/^(---|\.\.\.)\s*$/.test(t)) return esc(line.slice(0, line.length - t.length)) + span('m', t);
    var out = [];
    out.push(esc(line.slice(0, line.length - t.length)));
    var rest = t;
    var lm = /^-\s+/.exec(rest);
    if (lm) { emit(out, 'k', lm[0]); rest = rest.slice(lm[0].length); }
    if (rest.charAt(0) === '#') { emit(out, 'c', rest); return out.join(''); }
    var cm = splitComment(rest, ['#']);
    var body = cm[0], com = cm[1];
    var km = /^("[^"]*"|'[^']*'|[^:#\s][^:]*?)\s*:(\s|$)/.exec(body);
    if (km) {
      emit(out, 'p', km[1]);
      out.push(esc(body.slice(km[1].length, km[0].length)));
      out.push(yamlValue(body.slice(km[0].length)));
    } else {
      out.push(yamlValue(body));
    }
    if (com) emit(out, 'c', com);
    return out.join('');
  }
  function scanYaml(src) {
    var lines = src.split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) { out.push(scanYamlLine(lines[i])); if (i < lines.length - 1) out.push('\n'); }
    return out.join('');
  }

  // ---------- toml ----------
  function scanTomlLine(line) {
    var t = line.replace(/^\s+/, '');
    if (!t) return line;
    if (t.charAt(0) === '#') return esc(line);
    var ind = line.slice(0, line.length - t.length);
    if (t.charAt(0) === '[') {
      var e = line.indexOf(']');
      if (e > 0) {
        var end = e + 1;
        if (line.charAt(end) === ']') end++;
        return esc(ind) + span('h', line.slice(ind.length, end)) + scanValue(line.slice(end));
      }
    }
    var eq = line.indexOf('=');
    if (eq > 0) {
      return esc(ind) + span('p', line.slice(ind.length, eq)) + '=' + scanValue(line.slice(eq + 1));
    }
    return scanValue(line);
  }
  function scanToml(src) {
    var lines = src.split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) { out.push(scanTomlLine(lines[i])); if (i < lines.length - 1) out.push('\n'); }
    return out.join('');
  }

  // ---------- ini / cfg / conf ----------
  function scanIniLine(line) {
    var t = line.replace(/^\s+/, '');
    if (!t) return line;
    if (t.charAt(0) === ';' || t.charAt(0) === '#') return esc(line);
    var ind = line.slice(0, line.length - t.length);
    if (t.charAt(0) === '[') {
      var e = line.indexOf(']');
      if (e > 0) return esc(ind) + span('h', line.slice(ind.length, e + 1)) + scanValue(line.slice(e + 1));
    }
    var eq = line.search(/[=:]/);
    if (eq > 0) return esc(ind) + span('p', line.slice(ind.length, eq)) + esc(line.charAt(eq)) + scanValue(line.slice(eq + 1));
    return esc(line);
  }
  function scanIni(src) {
    var lines = src.split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) { out.push(scanIniLine(lines[i])); if (i < lines.length - 1) out.push('\n'); }
    return out.join('');
  }

  // ---------- csv ----------
  function scanCsv(src) {
    var out = [], i = 0, n = src.length;
    while (i < n) {
      var c = src.charAt(i);
      if (c === '"') {
        var j = i + 1;
        while (j < n) { var cj = src.charAt(j); if (cj === '"') { if (src.charAt(j + 1) === '"') { j += 2; continue; } j++; break; } if (cj === '\n') break; j++; }
        emit(out, 's', src.slice(i, j)); i = j; continue;
      }
      if (c === ',' || c === ';' || c === '\t') { emit(out, 'd', c); i++; continue; }
      if (c === '\n') { out.push('\n'); i++; continue; }
      var k = i;
      while (k < n && ',;\t\n"'.indexOf(src.charAt(k)) < 0) k++;
      var tok = src.slice(i, k);
      if (/^[+-]?(?:\d[\d_]*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(tok.trim())) emit(out, 'n', tok);
      else out.push(esc(tok));
      i = k;
    }
    return out.join('');
  }

  // ---------- log ----------
  var LOG_RE = /(\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)|(\b(?:ERROR|ERR|FATAL|CRITICAL|SEVERE|FAILED|FAIL)\b)|(\b(?:WARN(?:ING)?)\b)|(\b(?:INFO|NOTICE)\b)|(\b(?:DEBUG|TRACE)\b)|(\b(?:SUCCESS|OK)\b)/gi;
  function scanLogLine(line) {
    var out = [], last = 0, m;
    LOG_RE.lastIndex = 0;
    while ((m = LOG_RE.exec(line))) {
      if (m.index > last) out.push(esc(line.slice(last, m.index)));
      var cls = m[1] ? 'n' : (m[2] ? 'x' : (m[3] ? 'w' : (m[4] ? 'f' : (m[5] ? 'c' : 'l'))));
      emit(out, cls, m[0]);
      last = m.index + m[0].length;
      if (m[0].length === 0) LOG_RE.lastIndex++;
    }
    if (last < line.length) out.push(esc(line.slice(last)));
    return out.join('');
  }
  function scanLog(src) {
    var lines = src.split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) { out.push(scanLogLine(lines[i])); if (i < lines.length - 1) out.push('\n'); }
    return out.join('');
  }

  // ---------- markdown ----------
  var MD_INLINE = /(`+)([^`\n]*?)\1|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_|!?\[([^\]]*)\]\(([^)]*)\)|(https?:\/\/[^\s<>()]+)|(<\/?[A-Za-z][^>\n]*>)/g;
  function mdInline(text) {
    var out = [], last = 0, m;
    MD_INLINE.lastIndex = 0;
    while ((m = MD_INLINE.exec(text))) {
      if (m.index > last) out.push(esc(text.slice(last, m.index)));
      if (m[1]) emit(out, 's', m[0]);
      else if (m[3] || m[4] || m[5] || m[6] || m[7]) emit(out, 'e', m[0]);
      else if (m[8] !== undefined) emit(out, 'f', m[0]);
      else if (m[10]) emit(out, 'f', m[0]);
      else if (m[11]) emit(out, 'g', m[0]);
      else out.push(esc(m[0]));
      last = m.index + m[0].length;
      if (m[0].length === 0) MD_INLINE.lastIndex++;
    }
    if (last < text.length) out.push(esc(text.slice(last)));
    return out.join('');
  }
  function scanMarkdown(src, fence0) {
    var lines = src.split('\n'), out = [], fence = fence0 || null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fm = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
      if (fm) {
        if (!fence) { fence = fm[2].charAt(0); emit(out, 'm', line); }
        else if (fm[2].charAt(0) === fence) { fence = null; emit(out, 'm', line); }
        else emit(out, 's', line);
      } else if (fence) {
        emit(out, 's', line);
      } else {
        var hm = /^(\s{0,3})(#{1,6})(\s+.*)?$/.exec(line);
        if (hm) { out.push(esc(hm[1])); emit(out, 'h', hm[2] + (hm[3] || '')); }
        else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { emit(out, 'm', line); }
        else {
          var qm = /^(\s{0,3}(?:>\s?)+)/.exec(line);
          if (qm) { emit(out, 'q', qm[1]); out.push(mdInline(line.slice(qm[1].length))); }
          else {
            var lm = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?/.exec(line);
            if (lm) {
              out.push(esc(lm[1])); emit(out, 'k', lm[2]); out.push(esc(lm[3]));
              if (lm[4]) emit(out, 'l', lm[4]);
              out.push(mdInline(line.slice(lm[0].length)));
            } else out.push(mdInline(line));
          }
        }
      }
      if (i < lines.length - 1) out.push('\n');
    }
    return out.join('');
  }

  // ---------- batch ----------
  function scanBat(src) {
    var lines = src.split('\n'), out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var t = line.replace(/^\s+/, '');
      var ind = line.slice(0, line.length - t.length);
      if (/^(rem(\s|$)|::)/i.test(t)) out.push(esc(line));
      else if (/^:[A-Za-z0-9_]+/.test(t)) out.push(esc(ind) + span('h', t));
      else { var bo = []; scanCode(line, CFG.bat, bo); out.push(bo.join('')); }
      if (i < lines.length - 1) out.push('\n');
    }
    return out.join('');
  }

  // ---------- language configs ----------
  var CFG = {};

  var JS_KW = 'var let const function return if else for while do switch case default break continue new delete typeof instanceof in of this super class extends static get set async await yield try catch finally throw import export from as void with debugger';
  var TS_KW = JS_KW + ' interface type enum namespace declare abstract implements private public protected readonly keyof infer is asserts satisfies override module';
  var JS_LIT = 'true false null undefined NaN Infinity';
  var JS_TYP = 'Array Object String Number Boolean Math JSON Date RegExp Map Set WeakMap WeakSet Promise Symbol Error console window document setTimeout setInterval clearTimeout clearInterval fetch require module exports process';
  CFG.js = {
    kw: set(JS_KW), lit: set(JS_LIT), typ: set(JS_TYP),
    decl: { 'function': 'f', 'class': 't' },
    line: ['//'], block: [['/*', '*/']],
    strings: [{ q: '"', esc: true }, { q: "'", esc: true }, { q: '`', esc: true, ml: true }],
    func: true, regex: true
  };
  CFG.ts = {
    kw: set(TS_KW), lit: set(JS_LIT), typ: set(JS_TYP + ' any unknown never string number boolean object void bigint symbol Record Partial Required Readonly Pick Omit Exclude Extract'),
    decl: { 'function': 'f', 'class': 't', 'interface': 't', 'type': 't', 'enum': 't', 'namespace': 't' },
    line: ['//'], block: [['/*', '*/']],
    strings: [{ q: '"', esc: true }, { q: "'", esc: true }, { q: '`', esc: true, ml: true }],
    func: true, regex: true, at: true
  };

  CFG.py = {
    kw: set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'),
    lit: set('True False None'),
    typ: set('int float str bool list dict set tuple bytes bytearray object type range len print open super self cls Exception ValueError TypeError KeyError IndexError RuntimeError NotImplementedError StopIteration enumerate zip map filter sorted reversed sum min max abs any all isinstance hasattr getattr setattr len repr id input format'),
    decl: { 'def': 'f', 'class': 't' },
    line: ['#'], at: true, func: true,
    strings: [{ q: '"""', esc: true, ml: true }, { q: "'''", esc: true, ml: true }, { q: '"', esc: true }, { q: "'", esc: true }]
  };

  CFG.rs = {
    kw: set('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
    lit: set('true false'),
    typ: set('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc RefCell Cell HashMap HashSet BTreeMap BTreeSet Cow Path PathBuf OsString OsStr CString CStr Some None Ok Err'),
    decl: { 'fn': 'f', 'struct': 't', 'enum': 't', 'trait': 't', 'type': 't', 'mod': 't', 'impl': 't', 'const': null, 'static': null },
    line: ['//'], block: [['/*', '*/']],
    strings: [{ q: '"', esc: true }],
    func: true, macros: true, lifetime: true
  };

  CFG.c = {
    kw: set('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex'),
    lit: set('NULL true false'),
    typ: set('size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t uintptr_t intptr_t FILE bool'),
    decl: { 'struct': 't', 'enum': 't', 'union': 't', 'typedef': 't' },
    preproc: true, func: true,
    line: ['//'], block: [['/*', '*/']],
    strings: [{ q: '"', esc: true }, { q: "'", esc: true }]
  };

  CFG.cpp = {
    kw: set('auto break case char const constexpr continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace template typename public private protected virtual override final new delete this nullptr using try catch throw operator friend explicit noexcept decltype static_cast dynamic_cast const_cast reinterpret_cast mutable'),
    lit: set('NULL true false nullptr'),
    typ: set('size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t uintptr_t FILE bool string wstring vector map unordered_map set unordered_set list deque array pair tuple unique_ptr shared_ptr weak_ptr optional variant cout cin cerr endl std'),
    decl: { 'class': 't', 'struct': 't', 'enum': 't', 'union': 't', 'namespace': 't' },
    preproc: true, func: true,
    line: ['//'], block: [['/*', '*/']],
    strings: [{ q: '"', esc: true }, { q: "'", esc: true }]
  };

  CFG.java = {
    kw: set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield'),
    lit: set('true false null'),
    typ: set('String Integer Long Double Float Boolean Character Object List ArrayList Map HashMap Set HashSet System Math Arrays Collections Exception RuntimeException Thread StringBuilder Iterable Optional'),
    decl: { 'class': 't', 'interface': 't', 'enum': 't', 'record': 't' },
    line: ['//'], block: [['/*', '*/']], at: true, func: true,
    strings: [{ q: '"', esc: true }, { q: "'", esc: true }]
  };

  CFG.sql = {
    ci: true,
    kw: set('SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX VIEW JOIN INNER LEFT RIGHT FULL OUTER ON AS AND OR NOT NULL IS IN LIKE BETWEEN EXISTS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT UNIQUE CHECK CONSTRAINT ADD COLUMN RENAME TO TRUNCATE BEGIN COMMIT ROLLBACK TRANSACTION WITH RECURSIVE RETURNING IF REPLACE TEMP TEMPORARY DATABASE SCHEMA GRANT REVOKE ASC DESC CROSS NATURAL USING CAST OVER PARTITION WINDOW EXPLAIN ANALYZE VACUUM'),
    lit: set('NULL TRUE FALSE'),
    typ: set('INT INTEGER BIGINT SMALLINT TINYINT VARCHAR CHAR TEXT DATE DATETIME TIMESTAMP DECIMAL NUMERIC FLOAT DOUBLE BOOLEAN BLOB REAL NVARCHAR'),
    line: ['--'], block: [['/*', '*/']],
    strings: [{ q: "'", esc: true }, { q: '"', esc: true }],
    func: true
  };

  CFG.ps1 = {
    kw: set('begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using var while workflow'),
    lit: set('true false null'),
    typ: set('string int long bool array hashtable psobject scriptblock'),
    decl: { 'function': 'f', 'filter': 'f', 'class': 't', 'enum': 't' },
    line: ['#'], block: [['<#', '#>']],
    strings: [{ q: '"', esc: true, ml: true }, { q: "'", esc: true, ml: true }],
    dollar: true, cmdlet: true, func: true
  };

  CFG.bat = {
    kw: set('echo set if else for in do goto call exit setlocal endlocal shift pause choice title cd chdir dir copy move del erase mkdir md rmdir rd type find findstr start pushd popd cls color timeout tasklist taskkill attrib xcopy robocopy where not exist defined errorlevel off on enabledelayedexpansion'),
    lit: set('on off'),
    strings: [{ q: '"', esc: false }],
    percent: true
  };

  var EXT_LANG = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
    ts: 'ts', tsx: 'ts',
    json: 'json', jsonc: 'json', webmanifest: 'json',
    xml: 'xml', svg: 'xml', plist: 'xml', xaml: 'xml', csproj: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml',
    html: 'html', htm: 'html', xhtml: 'html',
    css: 'css', scss: 'css', less: 'css',
    yaml: 'yaml', yml: 'yaml',
    toml: 'toml',
    ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini',
    md: 'md', markdown: 'md', mdown: 'md', mkd: 'md', mdwn: 'md',
    py: 'py', pyw: 'py',
    rs: 'rs',
    c: 'c', h: 'c',
    cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp',
    java: 'java',
    sql: 'sql',
    ps1: 'ps1', psm1: 'ps1', psd1: 'ps1',
    bat: 'bat', cmd: 'bat',
    csv: 'csv', tsv: 'csv',
    log: 'log'
  };

  function langForPath(path) {
    var m = /\.([A-Za-z0-9_]+)$/.exec(String(path || ''));
    if (!m) return null;
    return EXT_LANG[m[1].toLowerCase()] || null;
  }

  function runCode(text, cfg) {
    var out = [];
    scanCode(text, cfg, out);
    return out.join('');
  }
  function runMarkup(text, html) {
    var out = [];
    scanMarkup(text, html, out);
    return out.join('');
  }
  function runCss(text) {
    var out = [];
    scanCss(text, out);
    return out.join('');
  }

  function highlight(text, lang) {
    if (!lang) return null;
    switch (lang) {
      case 'js': return runCode(text, CFG.js);
      case 'ts': return runCode(text, CFG.ts);
      case 'py': return runCode(text, CFG.py);
      case 'rs': return runCode(text, CFG.rs);
      case 'c': return runCode(text, CFG.c);
      case 'cpp': return runCode(text, CFG.cpp);
      case 'java': return runCode(text, CFG.java);
      case 'sql': return runCode(text, CFG.sql);
      case 'ps1': return runCode(text, CFG.ps1);
      case 'bat': return scanBat(text);
      case 'html': return runMarkup(text, true);
      case 'xml': return runMarkup(text, false);
      case 'css': return runCss(text);
      case 'json': return scanJson(text);
      case 'yaml': return scanYaml(text);
      case 'toml': return scanToml(text);
      case 'ini': return scanIni(text);
      case 'csv': return scanCsv(text);
      case 'log': return scanLog(text);
      case 'md': return scanMarkdown(text);
      default: return null;
    }
  }

  // Languages whose lines are independent (no token spans a newline).
  var LINE_BASED = { json: 1, yaml: 1, toml: 1, ini: 1, csv: 1, log: 1, bat: 1 };

  // Scans `sub` (which extends a little beyond `stopRel` so lookahead such as a tag
  // starting exactly at the stop position is still seen) and returns the last clean
  // boundary at or before `stopRel`.
  function scanPrefix(sub, lang, st, stopRel) {
    if (lang === 'css') return scanCss(sub, null, stopRel, st.depth, st.declStart);
    if (lang === 'html') return scanMarkup(sub, true, null, stopRel);
    if (lang === 'xml') return scanMarkup(sub, false, null, stopRel);
    return scanCode(sub, CFG[lang], null, stopRel, st.lineStart);
  }

  // Nearest clean boundary at or before `target` (chunked scan, cached checkpoints).
  function cleanStart(text, lang, target) {
    if (cleanLang !== lang) { resetCache(); cleanLang = lang; }
    var cp = cleanPts[0];
    for (var k = cleanPts.length - 1; k >= 0; k--) {
      if (cleanPts[k].pos <= target) { cp = cleanPts[k]; break; }
    }
    if (cp.pos === target) return cp;
    var pos = cp.pos, st = cp;
    while (pos < target) {
      var relStop = Math.min(target - pos, CHUNK);
      var sub = text.slice(pos, pos + relStop + 64);
      var rel = scanPrefix(sub, lang, st, relStop);
      var next = pos + rel;
      if (next <= pos) break; // a single token (e.g. block comment) covers the rest of the chunk
      pos = next;
      st = { pos: pos, lineStart: cleanState.lineStart, depth: cleanState.depth, declStart: cleanState.declStart };
      cleanPts.push(st);
    }
    return st;
  }

  // Renders lines [startLine, endLine] of `text` (lineStarts = offsets of each line start).
  // Returns { html, startLine } where startLine <= the requested startLine (may snap back so
  // that a multi-line comment/string/script block beginning above the window is included).
  function windowRender(text, lang, lineStarts, startLine, endLine) {
    var n = lineStarts.length;
    if (!n) return { html: '', startLine: 0 };
    if (startLine < 0) startLine = 0;
    if (startLine > n - 1) startLine = n - 1;
    if (endLine > n - 1) endLine = n - 1;
    if (endLine < startLine) endLine = startLine;
    var endOffset = endLine + 1 < n ? lineStarts[endLine + 1] : text.length;
    if (LINE_BASED[lang]) {
      return { html: highlight(text.slice(lineStarts[startLine], endOffset), lang) || '', startLine: startLine };
    }
    if (lang === 'md') {
      var fence = null;
      if (startLine > 0) {
        var limit = lineStarts[startLine];
        var fre = /^[ \t]*(`{3,}|~{3,})/gm, fm;
        while ((fm = fre.exec(text)) !== null) {
          if (fm.index >= limit) break;
          var fch = fm[1].charAt(0);
          if (!fence) fence = fch;
          else if (fch === fence) fence = null;
        }
      }
      return { html: scanMarkdown(text.slice(lineStarts[startLine], endOffset), fence), startLine: startLine };
    }
    var cp = cleanStart(text, lang, lineStarts[startLine]);
    var sl = startLine;
    for (var it = 0; it < 8; it++) {
      while (sl > 0 && lineStarts[sl] > cp.pos) sl--;
      if (lineStarts[sl] === cp.pos) break;
      // The clean boundary sits mid-line: try to snap to that line's own start.
      var cp2 = cleanStart(text, lang, lineStarts[sl]);
      if (cp2.pos === cp.pos) break;
      cp = cp2;
    }
    while (sl > 0 && lineStarts[sl] > cp.pos) sl--;
    var out = [];
    if (lineStarts[sl] < cp.pos) out.push(esc(text.slice(lineStarts[sl], cp.pos)));
    var sub = text.slice(cp.pos, endOffset);
    if (lang === 'css') scanCss(sub, out, Infinity, cp.depth, cp.declStart);
    else if (lang === 'html') scanMarkup(sub, true, out);
    else if (lang === 'xml') scanMarkup(sub, false, out);
    else scanCode(sub, CFG[lang], out, Infinity, cp.lineStart);
    return { html: out.join(''), startLine: sl };
  }

  function invalidateFrom(offset) {
    while (cleanPts.length > 1 && cleanPts[cleanPts.length - 1].pos > offset) cleanPts.pop();
  }
  function resetCache() {
    cleanPts.length = 1;
    cleanPts[0] = { pos: 0, lineStart: true, depth: 0, declStart: true };
  }

  window.__hl = {
    langForPath: langForPath,
    highlight: highlight,
    window: windowRender,
    invalidateFrom: invalidateFrom,
    resetCache: resetCache,
    MAX_LEN: MAX_LEN
  };
})();

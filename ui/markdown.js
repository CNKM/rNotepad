/* rNotepad Markdown renderer (GFM-ish, self-contained, no dependencies) */
(function (global) {
  'use strict';

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
  }

  function slugify(text) {
    var s = String(text || '').trim().toLowerCase();
    s = s.replace(/<[^>]+>/g, '');
    s = s.replace(/[\s]+/g, '-');
    s = s.replace(/[^\w\u4e00-\u9fff\u3400-\u4dbf-]/g, '');
    s = s.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
    return s || 'section';
  }

  function isRemoteUrl(url) {
    return /^(https?:)?\/\//i.test(url) || /^data:image\//i.test(url);
  }

  // Reject URLs that could execute script or read local files when rendered as links/images.
  function isSafeUrl(url) {
    var u = String(url || '').trim();
    if (/^(javascript|vbscript|file):/i.test(u)) return false;
    if (/^data:/i.test(u) && !/^data:image\//i.test(u)) return false;
    return true;
  }

  function renderInline(src) {
    var tokens = [];
    function hold(html) {
      tokens.push(html);
      return '\u0000' + (tokens.length - 1) + '\u0000';
    }
    var s = String(src == null ? '' : src);

    // code spans
    s = s.replace(/`([^`\n]+)`/g, function (m, code) {
      return hold('<code>' + escapeHtml(code) + '</code>');
    });
    // images (angle-bracket destinations may contain spaces; plain destinations use %20)
    s = s.replace(/!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)/g, function (m, alt, urlAngle, urlPlain, title) {
      var url = urlAngle || urlPlain || '';
      var t = title ? ' title="' + escapeAttr(title) + '"' : '';
      if (!isSafeUrl(url)) return hold(escapeHtml(alt));
      if (isRemoteUrl(url)) {
        return hold('<img src="' + escapeAttr(url) + '" alt="' + escapeAttr(alt) + '"' + t + '>');
      }
      return hold('<img data-local-src="' + escapeAttr(url) + '" alt="' + escapeAttr(alt) + '"' + t + '>');
    });
    // links
    s = s.replace(/\[([^\]]+)\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)/g, function (m, text, urlAngle, urlPlain, title) {
      var url = urlAngle || urlPlain || '';
      var t = title ? ' title="' + escapeAttr(title) + '"' : '';
      if (!isSafeUrl(url)) return hold(escapeHtml(text));
      return hold('<a href="' + escapeAttr(url) + '" data-href="' + escapeAttr(url) + '"' + t + '>' + renderInline(text) + '</a>');
    });
    // autolinks
    s = s.replace(/<(https?:\/\/[^>\s]+)>/g, function (m, url) {
      return hold('<a href="' + escapeAttr(url) + '" data-href="' + escapeAttr(url) + '">' + escapeHtml(url) + '</a>');
    });

    s = escapeHtml(s);

    // emphasis
    s = s.replace(/\*\*\*([^*]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+?)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+?)~~/g, '<del>$1</del>');

    // hard line breaks: two trailing spaces or trailing backslash
    s = s.replace(/ {2,}\n/g, '<br>');
    s = s.replace(/\\\n/g, '<br>');

    // restore tokens
    s = s.replace(/\u0000(\d+)\u0000/g, function (m, idx) {
      return tokens[+idx] || '';
    });
    return s;
  }

  function indentWidth(line) {
    var w = 0;
    for (var i = 0; i < line.length; i++) {
      if (line[i] === ' ') w++;
      else if (line[i] === '\t') w += 4;
      else break;
    }
    return w;
  }

  function stripIndent(line, n) {
    var removed = 0, i = 0;
    while (i < line.length && removed < n) {
      if (line[i] === ' ') { removed++; i++; }
      else if (line[i] === '\t') { removed += 4; i++; }
      else break;
    }
    return line.slice(i);
  }

  function listMatch(line) {
    return /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/.exec(line);
  }

  function isTableSeparator(line) {
    if (String(line).indexOf('|') < 0) return false;
    var cells = splitTableRow(line);
    if (!cells.length) return false;
    for (var i = 0; i < cells.length; i++) {
      if (!/^:?-+:?$/.test(cells[i])) return false;
    }
    return true;
  }

  function splitTableRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    var cells = [], cur = '';
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (c === '|') { cells.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  }

  function renderMarkdown(text) {
    var src = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    var lines = src.split('\n');
    var n = lines.length;
    var headings = [];
    var idCounts = Object.create(null);
    var out = '';

    function uniqueId(base) {
      if (!(base in idCounts)) { idCounts[base] = 0; return base; }
      idCounts[base] += 1;
      return base + '-' + idCounts[base];
    }

    function block(s, e, inner) {
      return '<div class="md-block" data-s="' + s + '" data-e="' + e + '">' + inner + '</div>';
    }

    function buildListHtml(ordered, startNum, items) {
      var tag = ordered ? 'ol' : 'ul';
      var res = '<' + tag + (ordered && startNum !== 1 ? ' start="' + startNum + '"' : '') + '>';
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        var prefix = '', cls = '';
        if (it.task !== null) {
          cls = ' class="task"';
          prefix = '<input type="checkbox" disabled' + (it.task ? ' checked' : '') + '> ';
        }
        var textHtml = renderInline(it.textLines.join('\n').replace(/\n/g, ' '));
        res += '<li' + cls + '>' + prefix + textHtml + (it.children.length ? it.children.join('') : '') + '</li>';
      }
      res += '</' + tag + '>';
      return res;
    }

    function parseListFrom(arr, startIdx) {
      var first = listMatch(arr[startIdx]);
      var baseIndent = indentWidth(first[1]);
      var ordered = /\d/.test(first[2]);
      var startNum = ordered ? parseInt(first[2], 10) : 1;
      var items = [];
      var cur = null;
      var i = startIdx;
      var total = arr.length;

      while (i < total) {
        var line = arr[i];
        if (!line.trim()) {
          var k = i + 1;
          while (k < total && !arr[k].trim()) k++;
          var nm = k < total ? listMatch(arr[k]) : null;
          if (nm && indentWidth(nm[1]) === baseIndent && (/\d/.test(nm[2]) === ordered)) {
            i = k;
            continue;
          }
          break;
        }
        var m = listMatch(line);
        var ind = indentWidth(line);
        if (m && ind === baseIndent && (/\d/.test(m[2]) === ordered)) {
          cur = { textLines: [m[4]], children: [], task: null };
          var tm = /^\[([ xX])\]\s+(.*)$/.exec(m[4]);
          if (tm) {
            cur.task = tm[1].toLowerCase() === 'x';
            cur.textLines[0] = tm[2];
          }
          items.push(cur);
          i++;
          continue;
        }
        if (cur && ind > baseIndent) {
          var blockLines = [];
          var j = i;
          while (j < total) {
            var l = arr[j];
            if (!l.trim()) {
              var p = j + 1;
              while (p < total && !arr[p].trim()) p++;
              if (p < total && indentWidth(arr[p]) > baseIndent) { blockLines.push(''); j++; continue; }
              break;
            }
            if (indentWidth(l) <= baseIndent) break;
            blockLines.push(l);
            j++;
          }
          var firstNonBlank = '';
          for (var b = 0; b < blockLines.length; b++) {
            if (blockLines[b].trim()) { firstNonBlank = blockLines[b]; break; }
          }
          var contentIndent = Math.min(indentWidth(firstNonBlank), baseIndent + 4);
          var dedented = blockLines.map(function (l) {
            return l.trim() ? stripIndent(l, contentIndent) : '';
          });
          var firstIdx = -1;
          for (var q = 0; q < dedented.length; q++) {
            if (dedented[q].trim()) { firstIdx = q; break; }
          }
          if (firstIdx >= 0 && listMatch(dedented[firstIdx]) && indentWidth(dedented[firstIdx]) === 0) {
            var sub = parseListFrom(dedented, firstIdx);
            cur.children.push(sub.html);
          } else {
            for (var d = 0; d < dedented.length; d++) cur.textLines.push(dedented[d]);
          }
          i = j;
          continue;
        }
        break;
      }
      return { html: buildListHtml(ordered, startNum, items), end: i };
    }

    function startsBlock(idx) {
      var l = lines[idx];
      if (!l) return false;
      if (/^ {0,3}(#{1,6})\s+/.test(l)) return true;
      if (/^ {0,3}(`{3,}|~{3,})/.test(l)) return true;
      if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(l)) return true;
      if (/^ {0,3}>/.test(l)) return true;
      if (/^ {0,3}([-*+]|\d{1,9}[.)])\s+/.test(l)) return true;
      if (l.indexOf('|') >= 0 && idx + 1 < n && isTableSeparator(lines[idx + 1])) return true;
      return false;
    }

    function renderQuoteInner(innerLines) {
      var parts = [];
      var para = [];
      function flush() {
        if (para.length) {
          parts.push('<p>' + renderInline(para.join('\n')) + '</p>');
          para = [];
        }
      }
      for (var q = 0; q < innerLines.length; q++) {
        if (!innerLines[q].trim()) flush();
        else para.push(innerLines[q]);
      }
      flush();
      return parts.join('');
    }

    var i = 0;
    while (i < n) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      var start = i;
      var m;

      // fenced code block
      m = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line);
      if (m) {
        var fenceChar = m[1].charAt(0);
        var fenceLen = m[1].length;
        var lang = m[2] || '';
        var j = i + 1;
        var closeRe = new RegExp('^\\s{0,3}' + (fenceChar === '`' ? '`' : '~') + '{' + fenceLen + ',}\\s*$');
        while (j < n && !closeRe.test(lines[j])) j++;
        var code = lines.slice(i + 1, Math.min(j, n)).join('\n');
        var endCode = Math.min(j + 1, n);
        out += block(start, endCode,
          '<pre><code' + (lang ? ' class="language-' + escapeAttr(lang) + '"' : '') + '>' + escapeHtml(code) + '</code></pre>');
        i = endCode;
        continue;
      }

      // ATX heading
      m = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (m) {
        var level = m[1].length;
        var raw = m[2].trim();
        var id = uniqueId(slugify(raw.replace(/[`*_~]/g, '')));
        headings.push({ level: level, text: raw.replace(/[`*_~]/g, ''), id: id, line: start });
        out += block(start, start + 1, '<h' + level + ' id="' + escapeAttr(id) + '">' + renderInline(raw) + '</h' + level + '>');
        i++;
        continue;
      }

      // horizontal rule
      if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        out += block(start, start + 1, '<hr>');
        i++;
        continue;
      }

      // blockquote
      if (/^ {0,3}>/.test(line)) {
        var inner = [];
        var qj = i;
        while (qj < n) {
          var ql = lines[qj];
          if (/^ {0,3}>/.test(ql)) {
            inner.push(ql.replace(/^ {0,3}> ?/, ''));
            qj++;
            continue;
          }
          if (ql.trim() && inner.length && inner[inner.length - 1].trim() && !startsBlock(qj)) {
            inner.push(ql);
            qj++;
            continue;
          }
          break;
        }
        out += block(start, qj, '<blockquote>' + renderQuoteInner(inner) + '</blockquote>');
        i = qj;
        continue;
      }

      // table
      if (line.indexOf('|') >= 0 && i + 1 < n && isTableSeparator(lines[i + 1])) {
        var header = splitTableRow(line);
        var sepCells = splitTableRow(lines[i + 1]);
        var aligns = sepCells.map(function (c) {
          var l = c.charAt(0) === ':', r = c.charAt(c.length - 1) === ':';
          return l && r ? 'center' : (r ? 'right' : (l ? 'left' : ''));
        });
        var tj = i + 2;
        var rows = [];
        while (tj < n && lines[tj].trim() && lines[tj].indexOf('|') >= 0) {
          rows.push(splitTableRow(lines[tj]));
          tj++;
        }
        var tHtml = '<table><thead><tr>';
        for (var h = 0; h < header.length; h++) {
          tHtml += '<th' + (aligns[h] ? ' align="' + aligns[h] + '"' : '') + '>' + renderInline(header[h]) + '</th>';
        }
        tHtml += '</tr></thead><tbody>';
        for (var r = 0; r < rows.length; r++) {
          tHtml += '<tr>';
          for (var c2 = 0; c2 < header.length; c2++) {
            tHtml += '<td' + (aligns[c2] ? ' align="' + aligns[c2] + '"' : '') + '>' + renderInline(rows[r][c2] || '') + '</td>';
          }
          tHtml += '</tr>';
        }
        tHtml += '</tbody></table>';
        out += block(start, tj, tHtml);
        i = tj;
        continue;
      }

      // list
      if (/^ {0,3}([-*+]|\d{1,9}[.)])\s+/.test(line)) {
        var listRes = parseListFrom(lines, i);
        out += block(start, listRes.end, listRes.html);
        i = listRes.end;
        continue;
      }

      // paragraph
      var pj = i + 1;
      while (pj < n && lines[pj].trim() && !startsBlock(pj)) pj++;
      out += block(start, pj, '<p>' + renderInline(lines.slice(i, pj).join('\n')) + '</p>');
      i = pj;
    }

    return { html: out, headings: headings };
  }

  global.MD = {
    render: renderMarkdown,
    slugify: slugify,
    escapeHtml: escapeHtml
  };
})(window);

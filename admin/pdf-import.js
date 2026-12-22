/*
 * RankFuel PSC – question importer.
 * Turns a PDF (or pasted text) of numbered MCQs into question objects. Runs fully in the browser:
 * pdf.js reads the PDF's text; the rules below find question numbers, A–D options, answers and explanations.
 *
 * Understands, for example:
 *   1. Who was the first CM of Kerala?            Q1) ...          1 . ...
 *   (A) Pattom  (B) EMS  (C) Achutha Menon  (D) R. Sankar          A) .. / A. .. / a) .. / [A] .. / A: ..
 *   Answer: B   ·  Ans: (B)  ·  Ans: EMS  ·  ഉത്തരം: B  ·  a * or ✓ next to the right option
 *   Explanation: ...  ·  വിശദീകരണം: ...
 * and a separate answer key, e.g. "ANSWER KEY" then "1-B 2-C 3-A" or "1. B" lines.
 */
const Importer = (() => {
  const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  let pdfReady = null;

  function ensurePdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    if (!pdfReady) pdfReady = new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = PDFJS + "pdf.min.js";
      s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; ok(); };
      s.onerror = () => { pdfReady = null; fail("Could not load the PDF reader. Check the internet connection."); };
      document.head.appendChild(s);
    });
    return pdfReady;
  }

  /** PDF → text, one printed line per line (items on the same baseline are joined left to right). */
  async function pdfToText(file, onProgress) {
    await ensurePdfJs();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const out = [];
    let chars = 0;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const x = it.transform[4], y = it.transform[5];
        const h = Math.abs(it.transform[3]) || it.height || 10;
        let row = rows.find(r => Math.abs(r.y - y) < Math.max(r.h, h) * 0.5);
        if (!row) rows.push(row = { y, h, items: [] });
        row.items.push({ x, w: it.width || 0, s: it.str });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) {
        r.items.sort((a, b) => a.x - b.x);
        let line = "", end = null;
        for (const it of r.items) {
          if (end !== null && it.x - end > r.h * 0.2 && !/\s$/.test(line) && !/^\s/.test(it.s)) line += " ";
          line += it.s;
          end = it.x + it.w;
        }
        out.push(line);
        chars += line.trim().length;
      }
      out.push("");
      onProgress && onProgress(p, pdf.numPages);
    }
    return { text: fixMalayalam(out.join("\n")), pages: pdf.numPages, chars };
  }

  /*
   * Many PDFs store Malayalam in the order it is drawn, not typed: the vowel signs െ േ ൈ come BEFORE the letter
   * ("േകരളം" for "കേരളം"), and ൊ ോ ൌ are split around it. If the text clearly is in drawn order (one of those
   * signs starting a word, which can't happen in typed text), put them back. Letters the PDF kept no text for
   * (often conjuncts like ട്ട, മ്പ) come out as \0; they're shown as � so they can be fixed by hand.
   */
  const ML_C = "[\\u0D15-\\u0D3A\\u0D7A-\\u0D7F]";
  const ML_CLUSTER = new RegExp("([\\u0D46\\u0D47\\u0D48])(" + ML_C + "(?:\\u0D4D\\u200D?" + ML_C + ")*)(\\u0D3E|\\u0D57)?", "g");
  function fixMalayalam(text) {
    if (/(^|[\s(\[,.'"“‘])[െേൈ]/m.test(text)) {
      text = text.replace(ML_CLUSTER, (_, sign, cluster, tail) => {
        if (sign === "െ" && tail === "ാ") return cluster + "ൊ";   // ൊ
        if (sign === "േ" && tail === "ാ") return cluster + "ോ";   // ോ
        if (sign === "െ" && tail === "ൗ") return cluster + "ൌ";   // ൌ
        return cluster + sign + (tail || "");
      });
    }
    // a vowel sign never starts a word: a space before one is a gap between PDF text pieces
    return text.replace(/\u0000/g, "�").replace(/[ \t]+([ാ-്ൗ])/g, "$1");
  }

  // ---------------------------------------------------------------- parsing

  const NUM = /^\s*(?:Q(?:uestion)?\s*\.?\s*(?:No\.?\s*)?)?(\d{1,3})\s*[.):\]]\s*/i;
  const PAIR = /(\d{1,3})\s*[-–—.):=]\s*\(?\s*([A-Da-d])\s*\)?(?=[\s,;.]|$)/g;
  const KEY_LINE = /^(?:\s*\d{1,3}\s*[-–—.):=]\s*\(?\s*[A-Da-d]\s*\)?[\s,;.]*)+$/;
  const KEY_HEAD = /^(?:answer\s*keys?|answers?|key|ഉത്തര\s*സൂചിക|ഉത്തരസൂചിക|ഉത്തരങ്ങൾ)\s*[:\-–]?\s*$/i;
  const ANS = /(?:^|\s)(?:Ans(?:wer)?s?|Correct\s+(?:answer|option)|Right\s+answer|ഉത്തരം|ശരിയുത്തരം)\s*(?:is\s*)?[:.\-–=)]*\s*/i;
  const EXPL = /(?:^|\s)(?:Explanation|Expl|Exp|Solution|Note|Reason|വിശദീകരണം)\s*[:.\-–]\s*/i;
  const MARK = /\s*[*✓✔√]\s*$|^\s*[*✓✔√]\s*/;   // a star / tick beside the right option

  const STYLES = [                 // how option letters are written; tried in this order
    { re: "\\(\\s*L\\s*\\)", pre: "" },
    { re: "\\[\\s*L\\s*\\]", pre: "" },
    { re: "L\\)", pre: "(?:^|\\s)" },
    { re: "L\\.", pre: "(?:^|\\s)", strict: true },
    { re: "L\\s*:", pre: "(?:^|\\s)", strict: true },
  ];

  const pairs = l => [...l.matchAll(PAIR)].map(m => [+m[1], m[2].toUpperCase()]);
  const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function findOptions(t) {
    let best = null;
    for (const letters of [["A", "B", "C", "D"], ["a", "b", "c", "d"]]) {
      for (const st of STYLES) {
        const pos = [];
        let from = 0;
        for (const L of letters) {
          const re = new RegExp("(" + st.pre + ")" + st.re.replace("L", L) + "\\s*", "g");
          re.lastIndex = from;
          const m = re.exec(t);
          if (!m) break;
          pos.push({ start: m.index + m[1].length, end: m.index + m[0].length });
          from = re.lastIndex;
        }
        const ok = st.strict ? pos.length === 4 : pos.length >= 2;
        if (ok && (!best || pos.length > best.length)) best = pos;
        if (best && best.length === 4) return best;
      }
    }
    return best;
  }

  function parseBlock(b, key) {
    const issues = [];
    let t = b.raw.replace(/\s+/g, " ").trim();
    let explain = "";
    const em = t.match(EXPL);
    if (em) { explain = t.slice(em.index + em[0].length).trim(); t = t.slice(0, em.index).trim(); }

    const pos = findOptions(t);
    let q = t, options = [], answer = -1;
    if (pos) {
      q = t.slice(0, pos[0].start).trim();
      options = pos.map((p, i) => t.slice(p.end, i + 1 < pos.length ? pos[i + 1].start : undefined).trim());
      // an "Answer: …" written after the last option
      const last = options.length - 1;
      const am = options[last].match(ANS);
      if (am) {
        const rest = options[last].slice(am.index + am[0].length).trim();
        options[last] = options[last].slice(0, am.index).trim();
        const lm = rest.match(/^\(?\s*([A-Da-d])\s*\)?(?=[\s.,;:)]|$)/);
        if (lm) answer = "ABCD".indexOf(lm[1].toUpperCase());
        else if (rest) {
          const r = norm(rest);
          answer = options.findIndex(o => norm(o) === r);
          if (answer < 0) answer = options.findIndex(o => norm(o) && (r.includes(norm(o)) || norm(o).includes(r)));
        }
      }
      // a tick or star on one option
      if (answer < 0) {
        const marked = options.findIndex(o => MARK.test(o));
        if (marked >= 0) answer = marked;
      }
      options = options.map(o => o.replace(MARK, "").trim());
    } else issues.push("options not found");

    if (answer < 0 && key.has(b.n)) answer = "ABCD".indexOf(key.get(b.n));
    if (answer >= options.length) answer = -1;
    if (pos && options.length < 4) issues.push(`only ${options.length} options`);
    if (options.some(o => !o)) issues.push("empty option");
    if (answer < 0) issues.push("answer missing");
    if (!q) issues.push("question text missing");
    if ((q + options.join("") + explain).includes("�")) issues.push("some letters unreadable (�) – fix by hand");
    return { n: b.n, q, options, answer, explain, issues };
  }

  /** Text → { questions, keyCount }. */
  function parse(text) {
    const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim());
    const key = new Map();
    const body = [];
    let inKey = false;
    for (const l of lines) {
      if (!l) { body.push(l); continue; }
      if (KEY_HEAD.test(l)) { inKey = true; continue; }
      if (KEY_LINE.test(l)) {
        const ps = pairs(l);
        if (inKey || ps.length >= 2) { ps.forEach(([n, a]) => key.set(n, a)); continue; }
      }
      body.push(l);
    }

    // split into numbered blocks. A number starts a new question only once the current one already has its
    // options (so "1. … 2. …" statements inside a question stay in it) and it follows on from the last number.
    const blocks = [];
    let cur = null;
    for (const l of body) {
      if (!l) continue;
      const m = l.match(NUM);
      if (m) {
        const n = +m[1];
        const done = cur && findOptions(cur.raw.replace(/\s+/g, " "));
        if (!cur || (done && (n === 1 || (n > cur.n && n <= cur.n + 3)))) {
          blocks.push(cur = { n, raw: l.slice(m[0].length) });
          continue;
        }
      }
      if (cur) cur.raw += "\n" + l;
    }
    return { questions: blocks.map(b => parseBlock(b, key)), keyCount: key.size };
  }

  return { pdfToText, parse, norm };
})();

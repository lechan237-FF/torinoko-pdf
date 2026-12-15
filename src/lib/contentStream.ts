// PDF content stream lexer/interpreter (PDF 32000-1:2008, section 7.8 / 9.4).
// Works on "binary strings" so that untouched bytes are preserved exactly when editing.

export type Operand =
  | { t: 'num'; v: number; s: number; e: number }
  | { t: 'name'; v: string; s: number; e: number }
  | { t: 'str'; v: string; hex: boolean; s: number; e: number } // v = raw bytes (binary string)
  | { t: 'arr'; v: Operand[]; s: number; e: number }
  | { t: 'dict'; s: number; e: number }
  | { t: 'other'; v: string; s: number; e: number };

export interface Op {
  op: string;
  args: Operand[];
  /** start offset of the first operand (or operator) */
  s: number;
  /** end offset (exclusive) of the operator */
  e: number;
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

export class ContentLexer {
  pos = 0;
  constructor(readonly src: string) {}

  private skipWs() {
    const s = this.src;
    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);
      if (WS.has(c)) this.pos++;
      else if (c === 0x25) {
        while (this.pos < s.length && s[this.pos] !== '\n' && s[this.pos] !== '\r') this.pos++;
      } else break;
    }
  }

  /** Parses the whole stream into operations. Unknown/broken tokens are skipped defensively. */
  parse(maxOps = 5_000_000): Op[] {
    const ops: Op[] = [];
    let args: Operand[] = [];
    let opStart = -1;
    const s = this.src;
    while (true) {
      this.skipWs();
      if (this.pos >= s.length) break;
      if (opStart < 0) opStart = this.pos;
      const tok = this.readObject();
      if (tok === null) {
        // operator
        const st = this.pos;
        while (this.pos < s.length) {
          const c = s.charCodeAt(this.pos);
          if (WS.has(c) || DELIM.has(c)) break;
          this.pos++;
        }
        if (this.pos === st) {
          this.pos++; // stray delimiter
          args = [];
          opStart = -1;
          continue;
        }
        const op = s.slice(st, this.pos);
        if (op === 'BI') {
          this.skipInlineImage();
          ops.push({ op: 'BI', args: [], s: opStart, e: this.pos });
        } else {
          ops.push({ op, args, s: opStart, e: this.pos });
        }
        if (ops.length > maxOps) throw new Error('コンテンツストリームが大きすぎます');
        args = [];
        opStart = -1;
      } else {
        args.push(tok);
        if (args.length > 10000) args = []; // runaway protection
      }
    }
    return ops;
  }

  /** Returns an operand, or null if the next token is an operator keyword. */
  private readObject(): Operand | null {
    const s = this.src;
    const st = this.pos;
    const c = s[this.pos];
    if (c === '/') {
      this.pos++;
      while (this.pos < s.length) {
        const cc = s.charCodeAt(this.pos);
        if (WS.has(cc) || DELIM.has(cc)) break;
        this.pos++;
      }
      const raw = s.slice(st + 1, this.pos).replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return { t: 'name', v: raw, s: st, e: this.pos };
    }
    if (c === '(') return this.readLiteral();
    if (c === '<') {
      if (s[this.pos + 1] === '<') return this.readDict();
      return this.readHex();
    }
    if (c === '[') {
      this.pos++;
      const items: Operand[] = [];
      for (let guard = 0; guard < 1_000_000; guard++) {
        this.skipWs();
        if (this.pos >= s.length) break;
        if (s[this.pos] === ']') {
          this.pos++;
          break;
        }
        const o = this.readObject();
        if (o === null) {
          // keyword inside array (true/false/null) - consume
          const ks = this.pos;
          while (this.pos < s.length && !WS.has(s.charCodeAt(this.pos)) && !DELIM.has(s.charCodeAt(this.pos))) this.pos++;
          if (this.pos === ks) this.pos++;
          items.push({ t: 'other', v: s.slice(ks, this.pos), s: ks, e: this.pos });
        } else items.push(o);
      }
      return { t: 'arr', v: items, s: st, e: this.pos };
    }
    if (/[0-9+\-.]/.test(c)) {
      while (this.pos < s.length && /[0-9+\-.eE]/.test(s[this.pos])) this.pos++;
      const v = parseFloat(s.slice(st, this.pos));
      return { t: 'num', v: Number.isFinite(v) ? v : 0, s: st, e: this.pos };
    }
    if (c === 't' && s.startsWith('true', this.pos) && this.isEnd(this.pos + 4)) {
      this.pos += 4;
      return { t: 'other', v: 'true', s: st, e: this.pos };
    }
    if (c === 'f' && s.startsWith('false', this.pos) && this.isEnd(this.pos + 5)) {
      this.pos += 5;
      return { t: 'other', v: 'false', s: st, e: this.pos };
    }
    if (c === 'n' && s.startsWith('null', this.pos) && this.isEnd(this.pos + 4)) {
      this.pos += 4;
      return { t: 'other', v: 'null', s: st, e: this.pos };
    }
    return null;
  }

  private isEnd(p: number) {
    if (p >= this.src.length) return true;
    const c = this.src.charCodeAt(p);
    return WS.has(c) || DELIM.has(c);
  }

  private readLiteral(): Operand {
    const s = this.src;
    const st = this.pos;
    this.pos++;
    let depth = 1;
    let out = '';
    while (this.pos < s.length && depth > 0) {
      const c = s[this.pos++];
      if (c === '\\') {
        const n = s[this.pos++];
        switch (n) {
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case '(': out += '('; break;
          case ')': out += ')'; break;
          case '\\': out += '\\'; break;
          case '\r':
            if (s[this.pos] === '\n') this.pos++;
            break;
          case '\n':
            break;
          default:
            if (n !== undefined && n >= '0' && n <= '7') {
              let oct = n;
              for (let k = 0; k < 2 && s[this.pos] >= '0' && s[this.pos] <= '7'; k++) oct += s[this.pos++];
              out += String.fromCharCode(parseInt(oct, 8) & 0xff);
            } else if (n !== undefined) out += n;
        }
      } else if (c === '(') {
        depth++;
        out += c;
      } else if (c === ')') {
        depth--;
        if (depth > 0) out += c;
      } else out += c;
    }
    return { t: 'str', v: out, hex: false, s: st, e: this.pos };
  }

  private readHex(): Operand {
    const s = this.src;
    const st = this.pos;
    this.pos++;
    let digits = '';
    while (this.pos < s.length && s[this.pos] !== '>') {
      const c = s[this.pos++];
      if (/[0-9A-Fa-f]/.test(c)) digits += c;
    }
    this.pos++;
    if (digits.length % 2) digits += '0';
    let out = '';
    for (let i = 0; i < digits.length; i += 2) out += String.fromCharCode(parseInt(digits.slice(i, i + 2), 16));
    return { t: 'str', v: out, hex: true, s: st, e: this.pos };
  }

  private readDict(): Operand {
    const s = this.src;
    const st = this.pos;
    this.pos += 2;
    let depth = 1;
    while (this.pos < s.length && depth > 0) {
      if (s.startsWith('<<', this.pos)) {
        depth++;
        this.pos += 2;
      } else if (s.startsWith('>>', this.pos)) {
        depth--;
        this.pos += 2;
      } else if (s[this.pos] === '(') this.readLiteral();
      else this.pos++;
    }
    return { t: 'dict', s: st, e: this.pos };
  }

  private skipInlineImage() {
    // BI <dict> ID <data> EI
    const s = this.src;
    const id = s.indexOf('ID', this.pos);
    if (id < 0) {
      this.pos = s.length;
      return;
    }
    let p = id + 3;
    while (p < s.length) {
      const k = s.indexOf('EI', p);
      if (k < 0) {
        this.pos = s.length;
        return;
      }
      const before = s.charCodeAt(k - 1);
      const after = k + 2 >= s.length ? 0x20 : s.charCodeAt(k + 2);
      if (WS.has(before) && (WS.has(after) || DELIM.has(after))) {
        this.pos = k + 2;
        return;
      }
      p = k + 2;
    }
    this.pos = s.length;
  }
}

export function parseContent(src: string): Op[] {
  return new ContentLexer(src).parse();
}

// ---- matrices ----
export type Matrix = [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m1 × m2 (apply m1 first, then m2) */
export function mul(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-9;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

export function serializeOperand(o: Operand): string {
  switch (o.t) {
    case 'num':
      return String(o.v);
    case 'name':
      return '/' + o.v;
    case 'str':
      return '<' + [...o.v].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('') + '>';
    case 'arr':
      return '[' + o.v.map(serializeOperand).join(' ') + ']';
    default:
      return 'null';
  }
}

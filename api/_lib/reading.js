// Builds readings from the shop's own notes (readings.json). Runs on the server so paid readings can't be faked.
const path = require('node:path');
const fs = require('node:fs');

const CARDS = JSON.parse(fs.readFileSync(path.join(__dirname, 'readings.json'), 'utf8'));

// How favourable each card is, used only to decide which choice wins in a comparison (-2 .. +2).
const SCORE = [
  1, 2, 0, 2, 1, 1, 2, 2, 1, 0, 1, 1, -1, -1, 1, -2, -2, 2, -1, 2, 1, 2,      // major arcana 0-21
  2, 1, 1, 2, -1, 2, 0, 1, 0, -1, 1, 1, 2, 2,                                // wands
  2, 2, 2, -1, -2, 1, -1, -1, 2, 2, 1, 1, 1, 1,                              // cups
  1, -1, -2, 0, -2, 0, -2, -2, -2, -2, 0, 0, 1, 1,                           // swords
  2, 0, 1, 0, -2, 1, 0, 1, 2, 2, 1, 1, 2, 2                                  // pentacles
];

const PRESETS = [
  { q: 'ช่วงนี้ชีวิตเราเป็นอย่างไรบ้าง', t: 'o' },
  { q: 'อีก 7 วันจะมีเรื่องอะไรดีๆ เข้ามา', t: 'o', lead: 'ในอีก 7 วันข้างหน้า' },
  { q: 'ความรักของเราช่วงนี้เป็นอย่างไร', t: 'l' },
  { q: 'ความรักในอีก 7 วันข้างหน้าจะเป็นอย่างไร', t: 'l', lead: 'ในอีก 7 วันข้างหน้า' },
  { q: 'งานช่วงนี้จะไปได้ดีไหม', t: 'w' },
  { q: 'อีก 7 วันจะมีข่าวดีเรื่องงานไหม', t: 'w', lead: 'ในอีก 7 วันข้างหน้า' },
  { q: 'เรื่องเงินเดือนนี้เป็นอย่างไร', t: 'm' },
  { q: 'การเรียนหรือการสอบจะผ่านไปด้วยดีไหม', t: 's' }
];

const NAME = { l: 'เรื่องความรัก', w: 'เรื่องงาน', m: 'เรื่องเงิน', s: 'เรื่องการเรียน' };

function guess(q) {
  const t = /รัก|แฟน|คนคุย|โสด|คู่|จีบ|เลิก|คืนดี|สามี|ภรรยา|แต่งงาน|เนื้อคู่/.test(q) ? 'l'
    : /เรียน|สอบ|มหาลัย|มหาวิทยาลัย|คณะ|ทุน|เกรด/.test(q) ? 's'
    : /เงิน|รวย|หนี้|ลงทุน|โชค|หวย|รายได้|ขาย|ธุรกิจ|หุ้น/.test(q) ? 'm'
    : /งาน|อาชีพ|เจ้านาย|หัวหน้า|สัมภาษณ์|ลาออก|เลื่อนตำแหน่ง|บริษัท/.test(q) ? 'w' : 'o';
  const lead = /7\s*วัน|สัปดาห์|อาทิตย์/.test(q) ? 'ในอีก 7 วันข้างหน้า' : /เดือนนี้|เดือนหน้า/.test(q) ? 'ในช่วงเดือนนี้' : '';
  return { q, t, lead };
}

const cut = s => s.replace(/^(ความรักช่วงนี้|งานช่วงนี้|ช่วงนี้)/, '');
function withLead(s, lead) {
  if (!lead) return s;
  const k = s.indexOf('ช่วงนี้');
  return k >= 0 && k < 16 ? s.slice(0, k) + lead + s.slice(k + 7) : lead + ' ' + s;
}

function validCards(cards, n) {
  return Array.isArray(cards) && cards.length === n && new Set(cards).size === n &&
    cards.every(c => Number.isInteger(c) && c >= 0 && c < 78);
}

// One question, three cards, one combined reading.
function single(P, cards) {
  const [a, b, c] = cards.map(i => CARDS[i]);
  const t = P.t;
  const ps = ['จากไพ่มองว่า' + withLead(a.o, P.lead)];
  if (t === 'o') {
    ps.push('นอกจากนี้ไพ่ยังบอกว่า' + cut(b.o));
    ps.push('และเมื่อมองต่อไปข้างหน้า ' + cut(c.o));
  } else {
    ps.push('ถ้าพูดถึง' + NAME[t] + 'โดยตรง ' + (P.lead || 'ช่วงนี้') + cut(a[t]) + ' ขณะเดียวกัน' + cut(b[t]) + ' และเมื่อมองต่อไปข้างหน้า ' + cut(c[t]));
    ps.push('ถ้ามองให้กว้างขึ้นอีกนิด ' + cut(b.o));
  }
  ps.push('สรุปแล้วไพ่ทั้งสามใบอยากบอกเราว่า ' + a.c + ' ' + b.c + ' และขอให้จำไว้ว่า ' + c.c);
  return {
    question: P.q,
    cards: cards.map(i => ({ i, n: CARDS[i].n })),
    paragraphs: ps,
    tip: b.c
  };
}

// Compare 2 or 3 choices, three cards each, then say which looks better.
function compare(question, options, cardSets) {
  const P = guess(question + ' ' + options.join(' '));
  const t = P.t;
  const pick = c => (t === 'o' ? c.o : c[t]);
  const results = options.map((opt, k) => {
    const [a, b, c] = cardSets[k].map(i => CARDS[i]);
    const score = cardSets[k].reduce((s, i) => s + SCORE[i], 0);
    return {
      option: opt,
      cards: cardSets[k].map(i => ({ i, n: CARDS[i].n })),
      score,
      paragraphs: [
        `ถ้าเราเลือก “${opt}” จากไพ่มองว่า` + cut(pick(a)),
        'ขณะเดียวกันไพ่ยังบอกว่า' + cut(pick(b)) + ' และเมื่อมองในระยะยาว ' + cut(pick(c)),
        ...(t === 'o' ? [] : ['ถ้ามองในภาพรวมของทางนี้ ' + cut(b.o)])
      ],
      tip: c.c
    };
  });
  const sorted = [...results].sort((x, y) => y.score - x.score);
  const best = sorted[0], gap = best.score - sorted[1].score;
  let verdict;
  if (gap >= 2) verdict = `จากไพ่ทั้งหมด ยิปโซมองว่า “${best.option}” ดีกว่าอย่างชัดเจน พลังของไพ่ฝั่งนี้เปิดทางให้เรามากกว่า ถ้าเลือกทางนี้แล้วตั้งใจทำ มีแนวโน้มออกมาดี`;
  else if (gap === 1) verdict = `จากไพ่ทั้งหมด ยิปโซมองว่า “${best.option}” ดีกว่าเล็กน้อย แต่ทางเลือกอื่นก็ไม่ได้แย่ ลองดูว่าทางไหนที่ใจเราเบาและสบายกว่า แล้วเลือกทางนั้น`;
  else verdict = 'จากไพ่ทั้งหมด ยิปโซมองว่าทางเลือกเหล่านี้มีพลังใกล้เคียงกัน ไม่มีทางไหนเสียเปรียบ ขอให้เราเลือกจากสิ่งที่ใจต้องการจริงๆ แล้วลงมือให้เต็มที่';
  return { question, results, best: gap ? best.option : null, verdict, tip: best.tip };
}

module.exports = { CARDS, PRESETS, guess, single, compare, validCards };

# Builds public/*.html from tpl/head.html + tpl/<page>.body.html. Run: python3 build.py
import pathlib
T = pathlib.Path(__file__).parent / 'tpl'; P = pathlib.Path(__file__).parent / 'public'
SHOP = 'ให้ยิปโซทำนาย'
TITLES = {'index': SHOP + ' · ดูดวงไพ่ทาโรต์ 24 ชั่วโมง', 'ask': 'ถามคำถามเจาะจง', 'compare': 'คำถามเปรียบเทียบ', 'packages': 'บริการและราคา',
  'pay': 'ชำระเงิน', 'login': 'เข้าสู่ระบบ', 'register': 'สมัครสมาชิก', 'account': 'บัญชีของเรา', 'admin': 'หลังบ้านร้าน',
  'know': 'สิ่งที่ควรรู้', 'terms': 'ข้อตกลงการใช้บริการ', 'privacy': 'นโยบายความเป็นส่วนตัว', 'forgot': 'ลืมรหัสผ่าน', 'reset': 'ตั้งรหัสผ่านใหม่'}
LEGAL = ['know', 'terms', 'privacy']
head = (T / 'head.html').read_text()
for name, title in TITLES.items():
    body = (T / f'{name}.body.html').read_text().replace('${SHOP}', SHOP)
    if name in LEGAL:
        body += '<script src="/common.js"></script>\n<script>{const u=document.getElementById("upd");if(u)u.textContent="7 ธันวาคม 2569";}</script>\n'
    t = title if name == 'index' else f'{title} · {SHOP}'
    (P / f'{name}.html').write_text(head.replace('{{TITLE}}', t) + body + '<div id="ftr"></div>\n</body></html>\n')
print('built', len(TITLES), 'pages')

# Zostaví ukážku z rovnakých súborov, aké používa ostrá aplikácia.
import base64,os,re,shutil,sys
R=os.path.dirname(os.path.dirname(os.path.abspath(__file__)));O=sys.argv[1];os.makedirs(O,exist_ok=True)
svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="24" fill="#fff"/><path d="M20 26h16l12 30 12-30h16L55 74H41z" fill="#1f4fff"/><path d="M11 38v14M85 38v14" stroke="#1f4fff" stroke-width="7" stroke-linecap="round"/></svg>'
logo='data:image/svg+xml;base64,'+base64.b64encode(svg.encode()).decode()
css=open(R+'/public/style.css').read();css=re.sub(r'@font-face\{[^}]*\}\n?','',css)
css+='''#demo{background:#0b1020;padding:8px 16px;--claude-color:#fff;--claude-background:transparent}#demo .seg{margin:auto}#demo .seg [aria-pressed=true]{background:#fff;color:#0b1020}
#root{min-height:0}a[href$="export"],[data-a=out]{display:none!important}[data-mode=k] .kl{height:calc(100dvh - 68px);flex:none}
@media(min-width:760px){[data-mode=k] .kl{max-width:410px;height:min(860px,calc(100dvh - 110px));margin-top:20px;border:10px solid #05070f;border-radius:50px;overflow:hidden}[data-mode=k]{background:light-dark(#dfe6ff,#05070f)}}
@media(max-width:620px){#demo .seg button{font-size:14px}}
'''
open(O+'/style.css','w').write(css)
for a,b in (('public/app.js','app.js'),('src/domain.js','domain.js'),('demo/demo.js','demo.js')): shutil.copyfile(R+'/'+a,O+'/'+b)
open(O+'/index.html','w').write(f'''<!DOCTYPE html>
<html lang="sk"><head><meta charset="utf-8"><title>Vladimir Coaching</title>
<meta name="claude:search" content="Skúšobná aplikácia Vladimir Coaching: mobilná aplikácia klienta s kalóriami, makrami, tréningom, prehľadom, motiváciou a chatom, zóna trénera a stránka s balíkmi. Modrý moderný vzhľad. Online coaching app, kalorické tabuľky, tréningový denník.">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap"><link rel="stylesheet" href="style.css"></head>
<body><header id="demo"><div class="seg" id="seg"></div><claude-people></claude-people><claude-comment></claude-comment><claude-share></claude-share></header>
<div id="root" style="flex:1;display:flex;flex-direction:column"></div><dialog id="dlg" aria-labelledby="dh"></dialog><div id="toast" role="status" hidden></div>
<script>globalThis.DEMO_LOGO="{logo}"</script><script type="module" src="demo.js"></script><script type="module" src="app.js"></script></body></html>''')

// The one inline script of a built page: it applies the theme saved by `setTheme` before the first
// paint, so a visitor who picked dark doesn't see the page light until app.js runs. The server's
// Content-Security-Policy allows it by its hash, so the CSP stays strict. (Plain text, no imports:
// the compiler that writes it into the HTML also runs in the browser, in the playground.)
export const THEME_JS = 'try{var t=localStorage.getItem("art-theme"),h=document.documentElement;if(t&&t!="auto"&&!h.dataset.theme)h.dataset.theme=t}catch(e){}';

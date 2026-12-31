// The web pages of the sign-in flow, and the page for invitations. Better Auth sends the browser here
// with the original request as a signed query string (?...&sig=...). Each page
// passes that whole string back as `oauth_query`, and Better Auth answers with
// the next address to go to: the company picker (only for people in several
// companies), the consent page, then the app's return address.
// Values from the address bar are shown with textContent, never as HTML.

const STYLE = `
  body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f5f8;color:#14161a}
  main{max-width:380px;margin:8vh auto;background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px #0001}
  h1{font-size:22px;margin:0 0 6px} p{color:#555;margin:0 0 18px}
  label{display:block;font-size:14px;margin:12px 0 4px} input{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border:1px solid #ccd;border-radius:8px}
  button{width:100%;margin-top:18px;padding:12px;font-size:16px;border:0;border-radius:8px;background:#1d2bd8;color:#fff;cursor:pointer}
  button.alt{background:#e7e8ee;color:#14161a} .err{color:#c2361f;min-height:1.5em;margin-top:10px}
  .switch{margin-top:14px;font-size:14px;text-align:center} code{background:#f0f1f5;padding:1px 4px;border-radius:4px}`;

const page = (title: string, body: string, script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${STYLE}</style></head>
<body><main>${body}</main><script>${script}</script></body></html>`;

// Shared helper for all pages: POST JSON to Better Auth, then follow its answer.
const POST_AND_FOLLOW = `
  const oauthQuery = location.search.slice(1);
  async function postAndFollow(path, body, errEl) {
    errEl.textContent = "";
    const res = await fetch("/api/auth" + path, {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { errEl.textContent = data.message || data.error_description || data.error || "Something went wrong."; return; }
    if (data.url) location.href = data.url; else errEl.textContent = "Signed in. You can close this tab.";
  }`;

export const signInPage = () =>
  page(
    "Sign in · Stockroom notes",
    `<h1 id="title">Sign in</h1>
     <p>to connect your Stockroom notes to your AI app.</p>
     <form id="f">
       <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
       <button id="go">Sign in</button>
       <div class="err" id="err" role="alert"></div>
     </form>
     <div class="switch"><a href="#" id="toggle">New here? Create an account</a></div>`,
    `${POST_AND_FOLLOW}
     let signUp = false;
     const $ = (id) => document.getElementById(id);
     $("toggle").onclick = (e) => {
       e.preventDefault(); signUp = !signUp;
       $("nameRow").hidden = !signUp; $("name").required = signUp;
       $("title").textContent = $("go").textContent = signUp ? "Create account" : "Sign in";
       $("toggle").textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
       $("password").autocomplete = signUp ? "new-password" : "current-password";
     };
     $("f").onsubmit = (e) => {
       e.preventDefault();
       const body = { email: $("email").value, password: $("password").value };
       if (signUp) postAndFollow("/sign-up/email", { ...body, name: $("name").value }, $("err"));
       else postAndFollow("/sign-in/email", body, $("err"));
     };`,
  );

// For someone who belongs to several companies: which one is this connection
// for? The list comes from the server and holds only their own companies.
export const chooseCompanyPage = () =>
  page(
    "Choose a company · Stockroom",
    `<h1>Choose a company</h1>
     <p>You belong to more than one. This connection will work for the one you choose. To use another later, connect again.</p>
     <div id="list"></div>
     <div class="err" id="err" role="alert"></div>`,
    `${POST_AND_FOLLOW}
     const err = document.getElementById("err");
     const list = document.getElementById("list");
     async function choose(id) {
       // 1. Save the choice in the sign-in session. The server refuses a
       // company the user isn't in. This call must NOT carry oauth_query:
       // it renews the session cookie, and with oauth_query Better Auth would
       // restart the sign-in there and send the user back here, in a loop.
       const res = await fetch("/api/auth/organization/set-active", {
         method: "POST", credentials: "include",
         headers: { "content-type": "application/json" },
         body: JSON.stringify({ organizationId: id }),
       });
       if (!res.ok) { err.textContent = "That company can't be chosen. Reload the page and try again."; return; }
       // 2. Go on to the consent page.
       await postAndFollow("/oauth2/continue", { postLogin: true }, err);
     }
     (async () => {
       const res = await fetch("/api/auth/organization/list", { credentials: "include" });
       if (!res.ok) { err.textContent = "Please start again from your AI app."; return; }
       for (const company of await res.json()) {
         const button = document.createElement("button");
         button.textContent = company.name;
         button.onclick = () => choose(company.id);
         list.append(button);
       }
     })();`,
  );

export const consentPage = () =>
  page(
    "Allow access · Stockroom notes",
    `<h1>Allow access?</h1>
     <p><b id="client">An app</b> wants to use your Stockroom notes as you.</p>
     <p>It asks for: <span id="scopes"></span></p>
     <button id="allow">Allow</button>
     <button id="deny" class="alt">Deny</button>
     <div class="err" id="err" role="alert"></div>`,
    `${POST_AND_FOLLOW}
     const q = new URLSearchParams(location.search);
     document.getElementById("client").textContent = q.get("client_id") || "An app";
     document.getElementById("scopes").textContent = (q.get("scope") || "").split(" ").join(", ");
     const err = document.getElementById("err");
     document.getElementById("allow").onclick = () => postAndFollow("/oauth2/consent", { accept: true }, err);
     document.getElementById("deny").onclick = () => postAndFollow("/oauth2/consent", { accept: false }, err);`,
  );

// Where an invited person says yes or no. The link is made by the invite_member
// tool. Better Auth checks everything again on the server: the invitation is
// open, the signed-in email is the invited one, and it is verified.
export const acceptInvitationPage = () =>
  page(
    "Invitation · Stockroom",
    `<h1 id="title">Your invitation</h1>
     <p id="text">One moment…</p>
     <form id="f" hidden>
       <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
       <label for="email">Email (the invited one)</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
       <button id="go">Sign in</button>
       <div class="switch"><a href="#" id="toggle">New here? Create an account</a></div>
     </form>
     <div id="answer" hidden>
       <button id="accept">Join</button>
       <button id="decline" class="alt">No, thanks</button>
     </div>
     <button id="other" class="alt" hidden>Use another account</button>
     <div class="err" id="err" role="alert"></div>`,
    `const $ = (id) => document.getElementById(id);
     const invitationId = new URLSearchParams(location.search).get("id") || "";
     const say = (title, text) => { $("title").textContent = title; $("text").textContent = text; };
     const show = (...ids) => { for (const id of ["f", "answer", "other"]) $(id).hidden = !ids.includes(id); };
     const post = (path, body) => fetch("/api/auth" + path, {
       method: "POST", credentials: "include",
       headers: { "content-type": "application/json" }, body: JSON.stringify(body),
     });
     const messageOf = async (res) => (await res.json().catch(() => ({}))).message || "Something went wrong. Try again.";

     async function load() {
       $("err").textContent = "";
       const res = await fetch("/api/auth/organization/get-invitation?id=" + encodeURIComponent(invitationId), { credentials: "include" });
       if (res.status === 401) { say("Your invitation", "Sign in with the email address that was invited."); show("f"); return; }
       if (!res.ok) {
         const { code, message } = await res.json().catch(() => ({}));
         if (code === "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION") {
           say("Your email isn't checked yet", "Stockroom must first check that this email address is yours. Ask the person who invited you, then open this link again.");
         } else if (code === "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION") {
           say("This is for someone else", "You are signed in with a different email address than the one that was invited.");
         } else say("This invitation can't be used", message || "It may have run out. Ask for a new one.");
         show("other"); return;
       }
       const invitation = await res.json();
       say("Join " + invitation.organizationName + "?", invitation.inviterEmail + " invited you as " + (invitation.role === "admin" ? "an admin." : "a member."));
       show("answer", "other");
     }

     let signUp = false;
     $("toggle").onclick = (e) => {
       e.preventDefault(); signUp = !signUp;
       $("nameRow").hidden = !signUp; $("name").required = signUp;
       $("go").textContent = signUp ? "Create account" : "Sign in";
       $("toggle").textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
       $("password").autocomplete = signUp ? "new-password" : "current-password";
     };
     $("f").onsubmit = async (e) => {
       e.preventDefault(); $("err").textContent = "";
       const body = { email: $("email").value, password: $("password").value };
       const res = await (signUp ? post("/sign-up/email", { ...body, name: $("name").value }) : post("/sign-in/email", body));
       if (!res.ok) { $("err").textContent = await messageOf(res); return; }
       load();
     };
     $("accept").onclick = async () => {
       const res = await post("/organization/accept-invitation", { invitationId });
       if (!res.ok) { $("err").textContent = await messageOf(res); return; }
       say("You're in", "Now connect Stockroom again in your AI app and choose this company.");
       show();
     };
     $("decline").onclick = async () => {
       const res = await post("/organization/reject-invitation", { invitationId });
       if (!res.ok) { $("err").textContent = await messageOf(res); return; }
       say("Invitation declined", "You can close this page.");
       show();
     };
     $("other").onclick = async () => { await post("/sign-out", {}); load(); };
     load();`,
  );

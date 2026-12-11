# Page bodies for NORA site-v2. Each: (file, title, meta description, claude:search, body HTML)
# DECISION markers in comments match decisions.html / DECISIONS.md.

EMAIL = "hello@norafoundation.io"  # DECISION 5: contact address, to confirm it exists

SAMPLE_CARD = """<div class="stage" aria-label="Example of a NORA One case, with made-up sample data">
<svg class="mark" viewBox="0 0 304 304" aria-hidden="true"><use href="#mark"/></svg>
<div class="ws">
<div class="ws-top"><b>Sample case</b><span>Sample data</span></div>
<h4>Papers, separated and named</h4>
<ul class="docs">
<li><span>Court order (signed)</span><time>Mar 4</time></li>
<li><span>Motion and exhibits</span><time>Jun 12</time></li>
<li><span>Notice of hearing</span><time>Aug 20</time></li>
</ul>
<h4>What NORA One found</h4>
<div class="finding"><p>Next hearing: September 18, 9:00 am</p><div class="chips"><span class="chip">Notice of hearing, p.1</span><span class="chip">Suggestion: you decide</span></div></div>
<div class="finding flag"><p>The order asks for a signed financial statement. None is on file yet.</p><div class="chips"><span class="chip gold">Flag: missing</span><span class="chip gold">Court order, p.3</span></div></div>
<p class="sample">Everything shown here is made up. No real case or person.</p>
</div></div>"""

STEPS = """<ol class="steps">
<li><h3>Add your papers</h3><p>Upload the whole stack, even if it is a mess. NORA One keeps your files exactly as you gave them.</p></li>
<li><h3>See what is there</h3><p>NORA One separates bundles into documents, names each one, and pulls out key dates for you to check.</p></li>
<li><h3>See what is missing</h3><p>NORA One compares your papers with your court orders and flags gaps, with the page it came from.</p></li>
</ol>
<p class="quiet" style="margin-top:18px">Keeping papers together, reading scans, word-for-word search and order checklists work for any kind of case. Naming court forms, pulling dates and checking against written court rules exist for one kind of case so far, Wisconsin child welfare (CHIPS), with more on the way.</p>"""

HOME = f"""<section class="hero"><div class="wrap">
<div>
<span class="tag">Alpha testers wanted</span>
<!-- DECISION 1: hero title. Alternative: "Clarity through evidence." -->
<h1>Make sense of your case.</h1>
<p class="lede">NORA One keeps your court papers in one place, shows the page behind every finding, and helps you get ready for your next step. It is for people handling any kind of legal matter on their own, in any court.</p>
<div class="cta"><a class="btn" href="alpha.html">Join the alpha</a><a class="btn ghost" href="how-it-works.html">See how it works</a></div>
<p class="quiet">We are inviting testers in small groups. There is no launch date yet.</p>
</div>
{SAMPLE_CARD}
</div></section>

<section class="band tint"><div class="wrap two">
<div><h2>Important facts rarely arrive in one place.</h2><p class="lede" style="margin-top:16px">Notices, orders, reports and letters come at different times, from different people. They can be hard to keep together and hard to read.</p></div>
<div><h2>See the source before you trust it.</h2><p class="lede" style="margin-top:16px">Every date, fact and flag in NORA One links back to a document, a page and the words on it. When your papers don't say, NORA One tells you so instead of guessing.</p></div>
</div></section>

<section class="band"><div class="wrap">
<h2>Who it's for</h2>
<p class="lede" style="margin-top:16px">People going through a legal matter without a lawyer, and the family and helpers beside them.</p>
<!-- DECISION 4: situations shown first. NORA One is for every practice area; these are examples, not a limit. -->
<div class="grid">
<a class="card" href="who-its-for.html#housing"><h3>Housing</h3><p>Repair problems, landlord letters, eviction notices.</p><span>Read more</span></a>
<a class="card" href="who-its-for.html#family"><h3>Family</h3><p>Custody, divorce, support and paternity cases.</p><span>Read more</span></a>
<a class="card" href="who-its-for.html#child-welfare"><h3>Child welfare</h3><p>CHIPS and dependency cases. Our deepest support today: Wisconsin CHIPS.</p><span>Read more</span></a>
<a class="card" href="who-its-for.html#money"><h3>Debt and consumer</h3><p>Collection lawsuits, repossession, lending and fraud.</p><span>Read more</span></a>
<a class="card" href="who-its-for.html#civil"><h3>Civil and small claims</h3><p>Contracts, injuries, property and money claims.</p><span>Read more</span></a>
<a class="card" href="who-its-for.html#agency"><h3>School, benefits and agencies</h3><p>504 plans and IEPs, benefit denials, agency hearings.</p><span>Read more</span></a>
</div>
<p style="margin-top:20px"><a href="who-its-for.html#more">Work, criminal, probate, civil rights, appeals and more</a></p>
</div></section>

<section class="band tint"><div class="wrap">
<h2>What NORA One does</h2>
<div class="grid">
<div class="card"><h3>One place for your papers</h3><p>Orders, reports, notices and letters live together in your case, in date order.</p></div>
<div class="card"><h3>Search what you have</h3><p>Find a word or a date across every page, even scanned ones. Search matches the words you type.</p></div>
<div class="card"><h3>Orders become checklists</h3><p>See what each court order asks of you, and keep track of what you have done.</p></div>
<div class="card"><h3>Gentle flags</h3><p>NORA One points out what may be missing, unclear or overdue, so you can ask about it or find it.</p></div>
</div>
</div></section>

<section class="band"><div class="wrap">
<h2>How it works</h2>
{STEPS}
<p style="margin-top:24px"><a href="how-it-works.html">More on how NORA One reads your papers</a></p>
</div></section>

<section class="band tint"><div class="wrap two">
<div class="card"><h3>Your privacy</h3><p>Your case papers are private and sensitive. Our privacy page is still a draft under review. We will publish the final version before we invite anyone to upload documents.</p><p><a href="privacy.html">Read the draft</a></p></div>
<div class="card gold"><h3>Not legal advice</h3><p>NORA One is a self-help tool. It is not legal advice and does not replace a lawyer. For advice about your case, talk to a lawyer or a legal aid office.</p><p><a href="contact.html#legal-help">Where to find legal help</a></p></div>
</div></section>

<section class="band"><div class="wrap two" style="align-items:center">
<div><h2>Help us test NORA One</h2><p class="lede" style="margin-top:16px">Alpha means early. Some things will be rough, and some will change. Your feedback decides what we fix first.</p></div>
<div><a class="btn" href="alpha.html">Join the alpha</a></div>
</div>
<!-- DONATE PLACEHOLDER (keep hidden): only after NORA Foundation has a legal entity, charitable-solicitation
     registration is checked, and a payment page owned by that entity exists. Never call gifts tax-deductible
     unless the entity's status supports it. -->
</section>"""

HOW = f"""<section class="page-head"><div class="wrap">
<h1>How NORA One works</h1>
<p class="lede">You shouldn't need a law degree to know what's in your own case file. NORA One reads your papers the way a careful clerk would: page by page, document by document. It shows you what it found and exactly where it found it. Nothing counts until you say so.</p>
</div></section>

<section class="band tint"><div class="wrap">
<h2>Three steps</h2>
{STEPS}
</div></section>

<section class="band"><div class="wrap">
<h2>What happens to your papers</h2>
<div class="grid">
<div class="card"><h3>1. Upload</h3><p>You add your papers. NORA One keeps a fingerprint of each file so it can show later that nothing changed.</p></div>
<div class="card"><h3>2. Read</h3><p>Typed pages are read as they are. Scanned pages are run through text recognition in a separate copy, and NORA One checks that your case number came out right.</p></div>
<div class="card"><h3>3. Split</h3><p>A bundle of many filings is cut back into separate documents, using the clerk's stamps, page numbers and court headings.</p></div>
<div class="card"><h3>4. Name</h3><p>Each document is matched to the court form it is printed on: a petition, a hearing notice, a signed order. Unsigned drafts are told apart from signed orders.</p></div>
<div class="card"><h3>5. Pull dates</h3><p>Dates printed in fixed places, like a hearing date or the date a judge signed, are shown to you as suggestions.</p></div>
<div class="card"><h3>6. Check</h3><p>Your papers are compared with your court orders and the rules for your type of case: what should exist, what is due, and when.</p></div>
<div class="card"><h3>7. Flag and cite</h3><p>Anything missing, conflicting, unclear or overdue is flagged, with the document, the page and the words behind it.</p></div>
</div>
<p class="depth" style="margin-top:24px">Steps 1 to 3, word-for-word search and order checklists work for any kind of case. Steps 4 to 7 need written rules for a kind of case in a state. So far those exist for Wisconsin child welfare (CHIPS), and they are still being checked against official texts. Rules for more kinds of cases and more states are being written.</p>
</div></section>

<section class="band tint"><div class="wrap two">
<div><h2>The page behind every finding</h2><p class="lede" style="margin-top:16px">Every date, fact and flag in NORA One links back to a document, a page and the words on it. If two papers disagree, you see both side by side. Compare before concluding. If NORA One couldn't read a page clearly, it tells you, instead of guessing.</p></div>
<div><h2>Your files stay yours</h2><p class="lede" style="margin-top:16px">NORA One never edits what you upload. Each file gets a digital fingerprint when you add it, so you can show later that it hasn't changed. Scanned pages are made readable in a separate copy.</p></div>
</div></section>

<section class="band"><div class="wrap two">
<div><h2>Suggestions, not decisions</h2><p class="lede" style="margin-top:16px">When NORA One spots a hearing date or recognises a signed order, it offers it to you as a suggestion, visible only to your side. You choose what to keep. Only then does it become part of your record.</p></div>
<div><h2>Why not just use a chatbot?</h2><p class="lede" style="margin-top:16px">A chatbot gives you an answer. NORA One gives you the page. It keeps conflicting accounts side by side, tells a signed order from a draft, and never treats "I couldn't find it" as "it isn't there."</p></div>
</div></section>

<section class="band tint"><div class="wrap">
<h2>About search</h2>
<p class="lede" style="margin-top:16px">Search in NORA One finds the exact words you type, across every readable page, and tells you how many pages it could read. Each result shows its document and page. Search by meaning, so that searching "visit" can also find "parenting time", is built but switched off in the alpha for now. When it is switched on, it runs on NORA's own server: your text is not sent to another company for it.</p>
</div></section>

<section class="band"><div class="wrap">
<h2>More in the workspace</h2>
<p class="lede" style="margin-top:16px">Pick your case type when you open a case: family, child welfare (CHIPS), housing or eviction, school accommodations, public benefits, or another civil matter. Rule checks exist only for Wisconsin CHIPS so far.</p>
<h3 style="margin-top:32px">Being added</h3>
<p class="depth">These are built and being tested. They are not in the alpha yet.</p>
<div class="grid">
<div class="card"><h3>Every kind of case</h3><p>More case types, such as consumer, employment, criminal defense, probate, civil rights, small claims, agency hearings and appeals. Your role in the case, like plaintiff, defendant, tenant or respondent, and the other parties named even when they are not on NORA One.</p></div>
<div class="card"><h3>Timeline and proof report</h3><p>Dated events from your record in order, and a report that separates what a shared document supports, on a page you can open, from what is not yet proven. It does not say whether something is true or what to do next.</p></div>
<div class="card"><h3>Records you asked for</h3><p>List what you asked the other side for and mark what came back, so you can see what is still missing, with the papers behind each item.</p></div>
<div class="card"><h3>What the court did</h3><p>For each filing, whether it was only proposed, declined, signed, entered or stayed, with the steps it rests on. A proposed order is never shown as an order.</p></div>
<div class="card"><h3>Findings with their quote</h3><p>Names, dates, case numbers and statutes pulled from your papers, each with the exact words it came from, checked word for word against that page. Then one sealed file of your shared record to keep or hand over.</p></div>
<div class="card"><h3>Possible copies</h3><p>A note when two uploads look like copies of the same pages, and a preview of a Dropbox import before anything is copied.</p></div>
</div>
</div></section>

<section class="band tint"><div class="wrap two">
<div><h3 style="margin-bottom:14px">NORA One will</h3><ul class="list"><li>Keep your papers together and unchanged</li><li>Make scanned pages readable and searchable</li><li>Show the page and words behind each finding</li><li>Flag what may be missing, conflicting or overdue</li><li>Say so when your papers don't answer something</li></ul></div>
<div><h3 style="margin-bottom:14px">NORA One won't</h3><ul class="list gold"><li>Give legal advice or tell you what to file</li><li>Predict how your case will turn out</li><li>File papers or talk to the court for you</li><li>Count anything as fact until you say yes</li></ul></div>
</div>
<div class="wrap">
<p class="quiet" style="margin-top:28px">NORA One is in invite-only alpha. It is not a law firm and does not give legal advice. Always check important details against the original documents.</p>
<p><a class="btn" href="alpha.html">Join the alpha</a></p>
</div></section>"""

def sit(id, title, lede, papers, help, dates, extra):
    li = lambda xs: "".join(f"<li>{x}</li>" for x in xs)
    return f"""<section class="sit" id="{id}"><h2>{title}</h2><p class="lede">{lede}</p>
<div class="cols3"><div class="card"><h3>Papers people often have</h3><ul>{li(papers)}</ul></div>
<div class="card"><h3>What NORA One helps with</h3><ul>{li(help)}</ul></div>
<div class="card"><h3>Dates that matter</h3><ul>{li(dates)}</ul></div></div>
<p class="depth">{extra}</p></section>"""

GENERAL = "Today NORA One keeps these papers together and unchanged, makes scans readable and lets you search them word for word. It does not have rules for this kind of matter yet, so it will not check deadlines or flag gaps here."

WHO = f"""<section class="page-head"><div class="wrap">
<h1>Who NORA One is for</h1>
<p class="lede">People handling a legal matter on their own, and the family members, friends and advocates helping them. Pick the situation closest to yours.</p>
<nav aria-label="Situations" class="chips" style="margin-top:8px"><a class="btn ghost small" href="#housing">Housing</a><a class="btn ghost small" href="#family">Family</a><a class="btn ghost small" href="#child-welfare">Child welfare</a><a class="btn ghost small" href="#money">Debt and consumer</a><a class="btn ghost small" href="#civil">Civil and small claims</a><a class="btn ghost small" href="#agency">School, benefits and agencies</a><a class="btn ghost small" href="#more">Something else</a></nav>
</div></section>
<section class="band"><div class="wrap">
{sit("family","Family","For parents and relatives in a custody, divorce, support or paternity case. Keep every filing and order in one dated place, and see what each order asks of you.",
 ["Petitions and court orders","Financial disclosures","Notices of hearing","Letters from the other side"],
 ["One dated place for every filing","Turning orders into checklists","Finding a word or date across all of them","Keeping the original files unchanged"],
 ["Hearing dates","Dates orders were signed","Deadlines set in an order"], GENERAL)}
{sit("child-welfare","Child welfare","For parents, relatives and advocates in a child-welfare (CHIPS or dependency) case. Keep your own record of the case, and understand what each order asks of you.",
 ["Petitions and court orders","Case plans and court reports","Notices of hearing","Letters from the agency"],
 ["Separating bundles into documents","Telling signed orders from proposed drafts","Turning orders into checklists","Flags for missing proof or overdue steps"],
 ["Hearing dates","Dates orders were signed","Deadlines set in an order"],
 "Deepest support today: Wisconsin child welfare (CHIPS). Those rules are a draft still being checked against official texts. Juvenile records can be confidential by law: please don't upload them until our privacy page is final.")}
{sit("housing","Housing","Dealing with a repair problem or an eviction notice? Track when you asked for a repair, compare the landlord's letters with inspection notes, and keep dated receipts.",
 ["Lease and notices","Repair requests and replies","Inspection notes","Receipts and photos"],
 ["One dated place for every letter","Finding a word or date across all of them","Keeping the original files unchanged"],
 ["When you asked for a repair","Dates on notices","Court dates, if there are any"], GENERAL)}
{sit("money","Debt and consumer","Sued over a debt, facing repossession or foreclosure, or dealing with a lender or seller? Line up the account papers, letters and court papers in one place.",
 ["Summons and complaint","Account statements and contracts","Collection letters","Your letters and receipts"],
 ["One dated place for every letter and filing","Turning orders into checklists","Finding a word or date across all of them"],
 ["The date you were served","Answer and hearing dates printed on papers","Payment dates"], GENERAL)}
{sit("civil","Civil and small claims","A contract dispute, an injury or property claim, or a money claim in small claims court, whichever side you are on.",
 ["Complaint or claim form","Contracts, invoices and receipts","Photos and messages","Court notices"],
 ["One dated place for every paper","Naming the other parties and their role","Turning orders into checklists"],
 ["Service and answer dates","Hearing and trial dates","Deadlines set in an order"], GENERAL)}
{sit("agency","School, benefits and agencies","A 504 plan or IEP, a benefits denial or overpayment, or another agency decision or hearing. Line up the notices, plans and what you sent, so you can see what was asked and when.",
 ["504 plans, IEPs and evaluations","Notices and denial letters","Forms you sent, and proof of when","Hearing notices"],
 ["One dated place for every notice and plan","Finding what a plan or notice says, word for word","Keeping the original files unchanged"],
 ["Meeting and hearing dates","Appeal deadlines printed on a letter","Review dates in a plan"], GENERAL)}
<section class="sit" id="more"><h2>Something else</h2><p class="lede">Work disputes, criminal defense, probate and guardianship, civil rights claims, appeals and matters after a judgment all fit too. NORA One keeps the papers of any case together, unchanged and searchable, and turns orders into checklists. Rules for more kinds of cases are being added.</p></section>
<p class="quiet" style="margin-top:40px">Whatever your situation, a lawyer or legal aid office can tell you what your papers mean for you. <a href="contact.html#legal-help">Where to find legal help</a>.</p>
<p><a class="btn" href="alpha.html">Join the alpha</a></p>
</div></section>"""

QA = [
 ("Is NORA One legal advice?", "<p>No. NORA One is a self-help tool. It helps you organise and read your own papers. It does not tell you what to do, predict how your case will go, or replace a lawyer. NORA Foundation is not a law firm.</p>"),
 ("Does a person check every finding?", "<p>No. You review every suggestion and its source before you rely on it. Nothing NORA One finds becomes part of your record until you say yes.</p>"),
 ("Does NORA One use AI?", "<p>Splitting, naming and pulling dates from court papers are done with written rules that can be checked. Some features may use an AI model from an outside provider. The privacy page will say which features, which providers, and what is sent, before anyone uploads real papers.</p>"),
 ("Can I search by meaning?", "<p>Not yet. Search finds the exact words you type. Search by meaning is built but switched off in the alpha for now. When it is on, it runs on NORA's own server, so your text is not sent to another company for it.</p>"),
 ("Is it free?", "<p>Yes, during the alpha. We will say what costs money before anything changes, and nobody will be charged without agreeing first. We are not taking donations yet.</p>"),
 ("Is my information safe?", "<p>Please read the <a href=\"privacy.html\">draft privacy page</a>. It is still under review. Until it is final, please don't upload real juvenile or family court records. What we can say now: your files are kept exactly as you uploaded them, and your side's private notes are not visible to other sides.</p>"),
 ("Which cases and places does it work for?", "<p>Any kind of case, in any state: keeping papers together, reading scans, word search and order checklists work for all of them. Checks against written court rules exist only for Wisconsin child welfare (CHIPS) cases so far, and those rules are still being checked. Rules for more kinds of cases and more states are being written.</p>"),
 ("When will NORA One launch?", "<p>There is no launch date. We are inviting testers in small groups and will grow as it gets better.</p>"),
 ("Can NORA One file papers or talk to the court for me?", "<p>No. NORA One does not file anything, and it does not contact the court, the agency or anyone else.</p>"),
 ("Who can sign up?", "<p>Adults (18 or older) handling a legal matter, and the family members and advocates helping them. Please don't put case details in the sign-up form.</p>"),
]
FAQ = """<section class="page-head"><div class="wrap"><h1>Questions and answers</h1><p class="lede">Plain answers, including the limits.</p></div></section>
<section class="band"><div class="wrap" style="max-width:860px">""" + "".join(
    f'<details class="qa"{" open" if i == 0 else ""}><summary>{q}</summary><div>{a}</div></details>' for i, (q, a) in enumerate(QA)) + """
<p style="margin-top:28px">Still have a question? <a href="contact.html">Contact us</a>.</p></div></section>"""

ALPHA = f"""<section class="page-head"><div class="wrap two">
<div><h1>Help us test NORA One</h1><p class="lede">We are opening NORA One to a small group of alpha testers. If you are handling a legal matter on your own, or helping someone who is, we would like your help.</p></div>
<div class="box"><h3 style="margin-bottom:14px">What alpha means</h3><ul>
<li>Alpha means early. Some things will be rough, and some will change.</li>
<li>Your feedback decides what we fix first.</li>
<li>We invite testers in small groups, by email. There is no launch date.</li>
<li>Check every suggestion NORA One makes before you rely on it.</li>
<li>It is not legal advice.</li></ul></div>
</div></section>
<section class="band"><div class="wrap two">
<div>
<h2 style="margin-bottom:16px">Ask for an invite</h2>
<p class="depth">Please don't send case details or documents here. We only need a way to reach you.</p>
<!-- DECISION 2: where sign-ups go. Preview: posts nowhere. Recommended later: a small Worker route saving to Cloudflare D1 and emailing Pat.
     To switch on: set SIGNUP.live = true and point SIGNUP.endpoint at that route. -->
<form class="signup" id="signup" action="/api/alpha-signup" method="post" novalidate>
<div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required><p class="err">Please enter an email address, like name@example.com.</p></div>
<div class="field"><label for="matter">What is your matter about?</label><select id="matter" name="matter" required><option value="">Choose one</option><option>Housing</option><option>Family</option><option>Child welfare</option><option>Debt or consumer</option><option>Civil or small claims</option><option>School, benefits or an agency</option><option>Work</option><option>Criminal defense</option><option>Something else</option></select><p class="err">Please choose one. "Something else" is fine.</p></div>
<div class="field"><label for="state">State <span class="hint">Optional. Helps us know where rules are needed next.</span></label><input id="state" name="state" type="text" autocomplete="address-level1"></div>
<div class="field"><label class="check"><input type="checkbox" id="adult" name="adult" required><span>I am 18 or older.</span></label><p class="err">You need to be 18 or older to join.</p></div>
<div class="field"><label class="check"><input type="checkbox" id="ack" name="ack" required><span>I understand NORA One is an alpha and is not legal advice.</span></label><p class="err">Please tick this to continue.</p></div>
<div><button class="btn" type="submit">Ask for an invite</button></div>
<div class="result" id="result" role="status" aria-live="polite"></div>
</form>
</div>
<div><h2 style="margin-bottom:16px">Who we are looking for</h2><ul class="list">
<li><b>People handling a matter on their own</b>Any kind of case: housing, family, debt, civil, school, benefits, work or something else.</li>
<li><b>Family and helpers</b>Grandparents, relatives and friends supporting someone through a case.</li>
<li><b>Advocates</b>People who help others stay organised through a case, alongside their lawyer.</li></ul>
<p class="quiet" style="margin-top:20px">Read the <a href="privacy.html">draft privacy page</a> to see what this form collects.</p></div>
</div></section>
<script>
{{
const SIGNUP={{endpoint:'/api/alpha-signup',live:false}};
const f=document.getElementById('signup'),out=document.getElementById('result');
const rules={{email:el=>/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(el.value.trim()),matter:el=>!!el.value,adult:el=>el.checked,ack:el=>el.checked}};
const say=t=>{{out.textContent=t;out.classList.add('show')}};
f.addEventListener('submit',async e=>{{
 e.preventDefault();let first=null;
 for(const[k,ok]of Object.entries(rules)){{const el=f.elements[k],box=el.closest('.field'),good=ok(el);box.classList.toggle('bad',!good);el.setAttribute('aria-invalid',String(!good));if(!good&&!first)first=el}}
 if(first){{first.focus();return}}
 if(!SIGNUP.live){{say('Thank you. Sign-ups are not being collected yet, so nothing was sent. To ask for an invite now, email {EMAIL}. Please don\\'t include case details.');return}}
 try{{const r=await fetch(SIGNUP.endpoint,{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{email:f.email.value.trim(),matter:f.matter.value,state:f.state.value.trim()}})}});
  if(!r.ok)throw 0;f.reset();say('Thank you. We invite testers in small groups and will email you.')}}
 catch{{say('Sorry, that did not go through. Please try again later, or email {EMAIL}.')}}
}});
}}
</script>"""

PRIVACY = f"""<section class="page-head"><div class="wrap" style="max-width:860px">
<h1>Privacy</h1>
<div class="draft-banner"><b>Draft.</b> This page is under review by a lawyer and may change. Until the final version is published here, please don't upload real juvenile or family court records to NORA One.</div>
</div></section>
<section class="band" style="padding-top:0;border-top:0"><div class="wrap prose" style="max-width:860px">
<div class="card"><h3>In short</h3><ul>
<li>This website has no ads and no tracking scripts.</li>
<li>The alpha sign-up form asks for your email, what your matter is about and, if you like, your state. Nothing else.</li>
<li>In NORA One, your files are kept exactly as you uploaded them, and your side's private notes are not shown to other sides.</li>
<li>We do not sell your information.</li></ul></div>
<h2>What this website collects</h2>
<p>The sign-up form collects your email address, the kind of matter you chose, and your state if you give it. We use these only to invite you to the alpha and to ask for feedback. <span class="tbc">To confirm:</span> where sign-ups are stored and for how long.</p>
<h2>What NORA One stores</h2>
<p>When you use NORA One, it stores your account email, the files you upload, a readable copy of scanned pages, and the notes and choices you make in your case. Each file gets a fingerprint so you can show it has not changed.</p>
<h2>Where it is stored</h2>
<p><span class="tbc">To confirm:</span> the hosting provider and region, how files are protected, and who on our side can see them.</p>
<h2>Outside services</h2>
<p><span class="tbc">To confirm:</span> which features send text to an AI provider, which provider, how much text, and whether that provider keeps it. Sign-in providers (such as Google) and file import (such as Dropbox) will be listed here.</p>
<h2>Deleting your information</h2>
<p><span class="tbc">To confirm:</span> how to delete your account and files, and how long backups are kept.</p>
<h2>Children</h2>
<p>Accounts are for adults. Court papers about children can be confidential by law. The final page will explain what that means for using NORA One.</p>
<h2>Questions</h2>
<p>Email {EMAIL}.</p>
<p class="quiet">Last changed: December 2026 (draft).</p>
</div></section>"""

ABOUT = """<section class="page-head"><div class="wrap"><h1>About NORA</h1><p class="lede">Understanding your own records should not require technical expertise or giving up control of your information.</p></div></section>
<section class="band"><div class="wrap two">
<div><h2 style="margin-bottom:16px">Why this exists</h2><p>Many people go through a court case, an eviction, a school dispute or a benefits appeal without a lawyer. They are handed stacks of papers, often scanned, stapled together and full of dates that matter. NORA One is a calm place to make sense of those papers, with the page behind every finding so nothing has to be taken on trust.</p><p>It started with child welfare (CHIPS) cases in Wisconsin, where the stakes are a family. It is built for any case a person faces on their own, and rules for more kinds of cases are being added.</p></div>
<div><h2 style="margin-bottom:16px">NORA Foundation and NORA One</h2><p><b>NORA One</b> is the tool, now in invite-only alpha at one.norafoundation.io.</p><p><b>NORA Foundation</b> is the name of the project building it. It is not yet a registered nonprofit or charity, so we are not asking for donations.</p><p>We are not a law firm, a court, a government agency or an emergency service.</p></div>
</div></section>
<section class="band tint"><div class="wrap two">
<div class="card"><h3>What we promise</h3><p>Say plainly what NORA One can and cannot do. Show the source. Never call a guess a fact. Ask before anything changes about cost.</p></div>
<div class="card"><h3>Built on open source</h3><p>NORA One builds on open-source software. Credits and licences will be listed here before public launch.</p></div>
</div></section>"""
# DECISION 3: AAPSL is left off the site entirely.

CONTACT = f"""<section class="page-head"><div class="wrap"><h1>Contact</h1><p class="lede">We read every message. We are a small team, so replies may take a few days.</p></div></section>
<section class="band"><div class="wrap two">
<div><h2 style="margin-bottom:16px">Email us</h2><p class="lede"><a href="mailto:{EMAIL}">{EMAIL}</a></p><p>Write to us about the alpha, feedback, or a problem with NORA One. Please don't send case details or documents by email.</p>
<h3 style="margin:28px 0 10px">What we can't help with</h3><p>We can't give legal advice, review your case, tell you what to file or speak to the court for you.</p></div>
<div><div class="card gold" style="margin-bottom:18px"><h3>In danger right now?</h3><p>Call 911. If a child is in danger, call 911 or your local child protective services.</p></div>
<div class="card" id="legal-help"><h3>Where to find legal help</h3><p><a href="https://www.lawhelp.org/">LawHelp.org</a> lists free legal aid by state.</p><p>Your county court's self-help centre can explain forms and court steps.</p><p>In Wisconsin: <a href="https://www.wicourts.gov/services/public/selfhelp/index.htm">Wisconsin Court System self-help</a>.</p><p>Your state bar's lawyer referral service can help you find a lawyer.</p></div></div>
</div></section>"""

S = "Dark night-blue website for NORA One, a self-help tool in alpha for people handling a legal matter on their own, with teal and gold accents and a glass flower mark. "
PAGES = [
 ("index.html","Home","NORA One keeps your court papers in one place and shows the page behind every finding. Invite-only alpha. Not legal advice.", S+"Home page with a sample case card showing documents and a flagged gap with its page, situation tiles, three steps and notices. Also a landing page.", HOME),
 ("how-it-works.html","How it works","How NORA One reads your papers: upload, read, split, name, pull dates, check and flag, with the page behind every finding.", S+"Explains how the tool reads court papers in seven steps, what it will and won't do, and that search matches exact words.", HOW),
 ("who-its-for.html","Who it's for","NORA One for any legal matter you handle on your own: housing, family, child welfare, debt, civil, school, benefits and more.", S+"Situation page with sections for housing, family, child welfare, debt and consumer, civil and small claims, and school, benefits and agencies, each listing papers, help and dates, plus a section for everything else.", WHO),
 ("faq.html","FAQ","Plain answers about NORA One, including its limits.", S+"Frequently asked questions in expandable rows: legal advice, human review, AI, search, cost, privacy, places, launch.", FAQ),
 ("alpha.html","Join the alpha","Ask for an invite to the NORA One alpha.", S+"Alpha sign-up page with what alpha means, who is wanted and a short form for email, matter type and state.", ALPHA),
 ("privacy.html","Privacy (draft)","Draft privacy page for NORA One, under review.", S+"Draft privacy policy page with a draft banner, a short summary and sections still to confirm.", PRIVACY),
 ("about.html","About","Why NORA One exists and what NORA Foundation is.", S+"About page: why the tool exists, the difference between the project and the tool, promises and open-source credit.", ABOUT),
 ("contact.html","Contact","Contact NORA, and where to find legal help.", S+"Contact page with an email address, what the team can't help with, an emergency note and links to legal help.", CONTACT),
]

DECISIONS_HTML = """<section class="page-head"><div class="wrap" style="max-width:900px"><h1>Decisions to confirm</h1><p class="lede">This preview uses the plan's recommended option for each open decision. Each one is marked in the page source with a DECISION comment so it is easy to flip. This page exists only in the preview build.</p></div></section>
<section class="band"><div class="wrap" style="max-width:900px"><div class="grid" style="grid-template-columns:minmax(0,1fr)">
<div class="card"><h3>1. Hero title</h3><p><b>Chosen:</b> "Make sense of your case." <b>Alternative:</b> "Clarity through evidence." (kept as the footer line). <b>Flip:</b> the h1 in the home page.</p></div>
<div class="card"><h3>2. Where sign-ups go</h3><p><b>Chosen for now:</b> the form posts nowhere. It checks the fields and tells the person nothing was sent and to email instead. <b>Recommended later:</b> a small Worker route that saves to Cloudflare D1 and emails you. <b>Flip:</b> set SIGNUP.live to true and the endpoint in alpha.html once the route exists.</p></div>
<div class="card"><h3>3. AAPSL</h3><p><b>Chosen:</b> left off the site until it is a real program.</p></div>
<div class="card"><h3>4. Situations shown</h3><p><b>Chosen:</b> housing, family, child welfare, debt and consumer, civil and small claims, and school, benefits and agencies, as sections of one page, plus "Something else" for every other area. NORA One is for every practice area; these are examples. Each can become its own page.</p></div>
<div class="card"><h3>5. Contact address</h3><p><b>Used:</b> hello@norafoundation.io as a placeholder. Please confirm it exists in iCloud mail, or give the right one.</p></div>
<div class="card gold"><h3>Before going public</h3><p>Lawyer review of the privacy page and the not-legal-advice wording; fill in the "To confirm" items on the privacy page; confirm whether docket loading (naming, dates) is switched on for alpha users; update the search wording when search by meaning ships; your go-ahead to unpark the Worker. Nothing was deployed and DNS, Access and the Worker were not touched.</p></div>
</div></div></section>"""

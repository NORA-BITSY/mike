# Usage: python3 -I make_fictional_bundle.py fictional-bundle.pdf   (needs reportlab)
# Fictional three-filing bundle for the docket loader tests. No real case.
import sys
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
out = sys.argv[1]
c = canvas.Canvas(out, pagesize=letter)
CASE = "2099JC000123"
def stamp(doc, n, of, date="03-01-2099", kind="Filed"):
    c.setFont("Helvetica", 8)
    c.drawString(60, 770, f"Case {CASE}      Document {doc}      {kind} {date}      Page {n} of {of}")
def caption(title_lines):
    c.setFont("Helvetica", 10)
    c.drawString(60, 730, "STATE OF WISCONSIN, CIRCUIT COURT, LAKESHORE COUNTY")
    c.drawString(60, 714, "IN THE INTEREST OF")
    c.drawString(60, 698, "Ada Q. Example")
    c.drawString(60, 686, "Name")
    c.drawString(60, 670, "01/15/2098")
    c.drawString(60, 658, "Date of Birth")
    y = 698
    c.setFont("Helvetica-Bold", 12)
    for t in title_lines:
        c.drawString(330, y, t); y -= 14
    c.setFont("Helvetica", 10)
def footer(text):
    c.setFont("Helvetica", 7)
    c.drawString(60, 40, text)
def body(lines, y=620):
    c.setFont("Helvetica", 10)
    for l in lines:
        c.drawString(60, y, l); y -= 14
# Filing 1: notice of hearing, 1 page
stamp(21, 1, 1)
caption(["Notice of Hearing", "(Juvenile)"])
body(["This case is scheduled for: Plea hearing", "", "Date        Time        Location", "04-02-2099  9:00 am     Lakeshore County Courthouse"])
footer("JD-1724(CCAP), 02/2018 Notice of Hearing (Juvenile)    Chapters 48 and 938, Wisconsin Statutes")
c.showPage()
# Filing 2: signed TPC order, 2 pages
stamp(22, 1, 2)
c.setFont("Helvetica", 9); c.drawString(60, 752, "DATE SIGNED: March 1, 2099"); c.drawString(60, 740, "Electronically signed by Hon. Fictional Judge")
caption(["Order for Temporary Physical Custody"])
body(["A Hearing for Temporary Physical Custody was held on [Date] 03/01/2099 , which is the effective date of this Order.", "THE COURT FINDS:"])
footer("JD-1711, 05/24 Order for Temporary Physical Custody (Secure/Non-secure)   §§48.21, Wisconsin Statutes")
c.showPage()
stamp(22, 2, 2)
body(["IT IS ORDERED:", "The child shall remain in non-secure custody.", "BY THE COURT:"], y=700)
footer("JD-1711, 05/24 Order for Temporary Physical Custody (Secure/Non-secure)   §§48.21, Wisconsin Statutes")
c.showPage()
# Filing 3: proposed (unsigned) permanency hearing order, 1 page
stamp(23, 1, 1)
caption(["Permanency Hearing Order", "with Termination of Parental Rights Notice"])
body(["A hearing was held on [Date] March 20, 2099 , which is the effective date of this Order.", "BY THE COURT:", "Circuit Court Judge"])
footer("JD-1791T, 12/24 Permanency Hearing Order with TPR Notice")
c.showPage()
c.save()

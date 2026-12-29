"""Generate the migration demo: a client's contact export and a CRM template.

Every person, company, address, and number is made up. The export holds the
problems a real one tends to: title lines above the header, names in one
column, phones five ways, ZIP codes missing their zero, company names spelled
several ways, old status codes, hidden characters, broken accents, repeated
contacts, and dates that disagree about month and day.

    python sample_data/create_contacts.py
"""

from __future__ import annotations

import csv
from pathlib import Path

HEADER = [
    "Client ID", "Contact Name", "Company", "E-mail", "Home Phone", "City State Zip",
    "Zip", "Status Cd", "Signup", "Balance", "Old Notes",
]

ROWS = [
    ["C-1001", "Hollis, Dana M", "Bluefern Supply Co.", "dana.hollis@example.com", "(856) 555-0101", "Camden, NJ 08102", "8102", "A", "03/14/2021", "$1,250.00", "Prefers email"],
    ["C-1002", "Marcus Tillery", "Bluefern Supply Co", "MARCUS.TILLERY@EXAMPLE.COM", "856.555.0102", "Vineland, New Jersey 08360", "8360", "A", "2021-04-02", "980.5", ""],
    ["C-1003", "Priya Venn", "Northgate Dental", "priya.venn@example.com", "856-555-0103 x12", "Trenton NJ 08608", "8608", "I", "4/28/2021", "$0.00", "N/A"],
    ["C-1004", "Sof\u00c3\u00ada Ibarra", "Northgate  Dental", "sofia.ibarra@example.com", "8565550104", "Newark, NJ 07102", "7102", "A", "05/17/2021", "2,300", "Second office"],
    ["C-1005", "Owen Petrakis Jr.", "Harbor & Vale LLC", "owen.p@example.com", "+1 856 555 0105", "Wilmington, DE 19801", "19801", "P", "June 3, 2021", "415.25", ""],
    ["C-1006", "Lena Okafor", "HARBOR & VALE LLC", "lena.okafor@example", "856 555 0106", "Dover, Delaware 19901", "19901", "A", "2021-06-21", "$88.10", "-"],
    ["C-1007", "Tobias Reyn", "Vale & Harbor LLC", "tobias.reyn@example.com", "555-0107", "Philadelphia, PA 19103", "19103", "a", "07/08/2021", "1,040.00", ""],
    ["C-1008", "Amara de la Cruz", "Cedar Loop Clinic", "amara.dlc@example.com", "(856) 555-0108", "Cherry Hill, NJ 08002", "8002", "A", "07/30/2021", "$3,412.75", "VIP"],
    ["C-1009", "Dana Hollis", "Bluefern Supply Co.", "Dana.Hollis@example.com", "", "Camden, NJ 08102", "8102", "A", "03/14/2021", "", "Duplicate of 1001?"],
    ["C-1010", "Grant Whitlow", "Cedar Loop Clinc", "grant.whitlow@example.com", "856-555-0110", "Glassboro, NJ 08028", "8028", "I", "08/19/2021", "$560.00", ""],
    ["C-1011", "Ines Carrow", "Pinebrook Schools", "ines.carrow@example.com", "856/555/0111", "Princeton, N.J. 08540", "8540", "A", "9/9/2021", "720", "n/a"],
    ["C-1012", "Kofi Brandt", "Pinebrook Schools\u200b", "kofi.brandt@example.com", "(856)555-0112", "Allentown, PA 18101", "18101", "X", "09/27/2021", "$1,999.99", ""],
    ["", "", "", "", "", "", "", "", "", "", ""],
    ["C-1013", "Maeve Sandoval", "Pinebrook School", "maeve.sandoval@example.com", "856-555-0113", "Edison, NJ 08817", "8817", "A", "10/12/2021", "$145.00", ""],
    ["C-1014", "Joel Ferrante", "Orchard Lane Farms", "", "856-555-0114", "Salem, NJ 08079", "8079", "A", "10/30/2021", "(75.00)", "Credit on file"],
    ["C-1015", "Ruth Adeyemi", "Orchard Lane Farms", "ruth.adeyemi@example.com", "8565550115", "Newark, DE 19711", "19711", "A", "11/15/2021", "$2,018.40", ""],
    ["C-1015", "Ruth Adeyemi", "Orchard Lane Farms", "ruth.adeyemi@example.com", "8565550115", "Newark, DE 19711", "19711", "A", "11/15/2021", "$2,018.40", ""],
    ["C-1016", "Silas Monroe", "Cedar Loop Clinic", "silas.monroe@example.com", "856-555-0116", "Reading, PA 19601", "19601", "I", "12/03/2021", "$310.00", "Moved"],
    ["C-1017", "Hana Whitcombe", "Northgate Dental", "hana.whitcombe@example.com", "(856) 555-0117", "Camden, NJ 08103", "8103", "A", "12/22/2021", "$675.30", ""],
    ["C-1018", "Theo O\u00e2\u20ac\u2122Rourke", "Harbor & Vale LLC", "theo.orourke@example.com", "+18565550118", "Lancaster, PA 17601", "17601", "P", "2022-01-05", "$90.00", ""],
]

TITLE = [["Client contact export"], ["Prepared for migration, made-up data"], []]

TEMPLATE = [
    "External ID", "First Name", "Last Name", "Email", "Phone", "Account Name",
    "City", "State", "Postal Code", "Status", "Start Date", "Balance",
]


def main() -> None:
    out_dir = Path(__file__).resolve().parent
    with (out_dir / "client_contacts.csv").open("w", newline="", encoding="utf-8") as fh:
        csv.writer(fh).writerows([*TITLE, HEADER, *ROWS])
    with (out_dir / "crm_template.csv").open("w", newline="", encoding="utf-8") as fh:
        csv.writer(fh).writerow(TEMPLATE)
    print(f"Wrote {out_dir / 'client_contacts.csv'}")
    print(f"Wrote {out_dir / 'crm_template.csv'}")


if __name__ == "__main__":
    main()

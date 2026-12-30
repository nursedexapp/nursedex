export const NOW = "2026-10-21T14:15:00.000Z";

export const REPOSITORY = "nursedexapp/nursedex";
export const RUN_ID = "51834440238";
export const SECRET = "made-up-for-the-print";
export const DATABASE = "https://database.example.com";

export const ASKED_BY = "U0EXAMPLE1";
export const DECIDED_BY = "U0EXAMPLE2";

const SENTENCES = [
  "Maya Ortiz (maya.ortiz@example.com) saw this on the search page at 9:05 AM and again on her profile.",
  "Sam Whitfield (sam.whitfield@example.com) opened the same page on a phone and it loaded without the photo.",
  "Priya Nolan (priya.nolan@example.com) asked for the button to stay where it is and for the wording to change.",
];

export function words(length: number): string {
  const all: string[] = [];
  let total = 0;
  for (let next = 0; total < length; next += 1) {
    const sentence = SENTENCES[next % SENTENCES.length];
    all.push(sentence);
    total += sentence.length + 1;
  }
  const text = `${all.join(" ")} `;
  const cut = text.slice(0, length);
  return text.slice(length - 1, length + 1).includes(" ")
    ? cut.replace(/ $/, ".")
    : cut.replace(/\S+$/, (part) => "w".repeat(part.length));
}

export function daysAgo(days: number): string {
  return new Date(Date.parse(NOW) - days * 24 * 60 * 60 * 1000).toISOString();
}

export const DATABASE_ERROR = `canceling statement due to statement timeout while reading the row of ${words(900)}`;

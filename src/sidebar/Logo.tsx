/** Logo A: wordmark ANSI Shadow, bloques blancos con sombra violeta. */
const WORDMARK = [
  "     ██╗██╗ ██████╗ ",
  "     ██║██║██╔════╝ ",
  "     ██║██║██║  ███╗",
  "██   ██║██║██║   ██║",
  "╚█████╔╝██║╚██████╔╝",
  " ╚════╝ ╚═╝ ╚═════╝ ",
];

export function Logo() {
  return (
    <pre className="logo" aria-label="Jig">
      {WORDMARK.map((line, i) => (
        <div key={i}>
          {[...line].map((ch, j) =>
            ch === "█" ? ch : <span key={j} className="logo-shadow">{ch}</span>,
          )}
        </div>
      ))}
    </pre>
  );
}

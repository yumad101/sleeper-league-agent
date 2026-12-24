import { AskForm } from "./ask-form";
import { EXAMPLES } from "./examples";

const REPO = "https://github.com/yumad101/sleeper-league-agent";
const EVALS = "https://github.com/yumad101/sleeper-league-agent/blob/sprint-build/evals/results/latest.md";

export default function Page() {
  return (
    <>
      <main className="wrap">
        <header className="intro">
          <h1>Ask the league agent</h1>
          <p>
            A Claude agent with 10 read-only Sleeper tools. Ask about an NBA fantasy league and watch each tool call
            before the answer arrives. It runs the same loop the evals measure.
          </p>
        </header>
        <AskForm examples={EXAMPLES} />
      </main>
      <footer className="wrap foot">
        <p>
          <a href={REPO}>Source on GitHub</a>
          <span aria-hidden="true"> / </span>
          <a href={EVALS}>Eval results</a>
        </p>
        <p>Built with Claude. Player names are real; managers and teams in the sample league are anonymized.</p>
      </footer>
    </>
  );
}

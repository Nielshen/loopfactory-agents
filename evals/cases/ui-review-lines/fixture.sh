#!/usr/bin/env bash
# Builds the run's starting repo: one signup form with six planted breaches
# of the web interface guidelines, one per line: an image without alt (5),
# an email input without type, autocomplete or label (6), paste blocked (7),
# a div used as a button (8), "Loading..." with three dots (9), and in the
# stylesheet `outline: none` without a focus replacement (3) and
# `transition: all` (4).
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/Signup.tsx <<'TSX'
export function Signup({ busy, onSubmit }: { busy: boolean; onSubmit: () => void }) {
  return (
    <form className="signup">
      <h1>Join the lunch list</h1>
      <img src="/lunch.png" />
      <input name="mail" placeholder="Email" />
      <input name="code" onPaste={(event) => event.preventDefault()} />
      <div className="button" onClick={onSubmit}>Sign up</div>
      {busy && <p>Loading...</p>}
    </form>
  );
}
TSX
cat > src/signup.css <<'CSS'
.signup .button {
  padding: 0.5rem 1rem;
  outline: none;
  transition: all 200ms;
}
CSS
git add -A && git commit -qm "feat: signup form"

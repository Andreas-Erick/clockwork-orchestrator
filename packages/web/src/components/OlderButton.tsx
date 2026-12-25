interface Props {
  readonly what: "chats" | "tasks";
  readonly state: "idle" | "loading" | "failed";
  readonly onClick: () => void;
}

/** The last row of a list that has more on the server. */
export function OlderButton({ what, state, onClick }: Props) {
  return (
    <li>
      <button type="button" className="btn btn--quiet" aria-busy={state === "loading"} onClick={onClick}>
        Show older {what}
      </button>
      {state === "failed" ? <span role="alert"> Couldn't load older {what}. Try again.</span> : null}
    </li>
  );
}

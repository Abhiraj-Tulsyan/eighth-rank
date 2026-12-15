import classes from "./Online.module.css";

/**
 * Words that may begin with the friend's name ("Asha's move", "Asha won!", "Asha 9:58") on one
 * line: a long name (up to 20 characters) is shortened with … and the rest is never cut. Other
 * words are shown as they are.
 */
export function FriendWords({ words, name }: { words: string; name: string | null }) {
  if (!name || !words.startsWith(name)) return words;
  return (
    <span className={classes.friendWords}>
      <span className={classes.friendWordsName}>{name}</span>
      <span className={classes.friendWordsRest}>{words.slice(name.length)}</span>
    </span>
  );
}

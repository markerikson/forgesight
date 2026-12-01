import type { MouseEvent, ReactNode } from "react";
import { githubUrlForKey, isPlainClick } from "../links.ts";
import { pathForSelection } from "../paths.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import { navigate, openSubject, subjectSection } from "../store/view.ts";
import styles from "./SubjectLink.module.css";

/** Small link that always opens `url` on GitHub in a new tab. */
export function GitHubIcon({ url }: { url: string }) {
  return (
    <a
      className={styles.github}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title="Open on GitHub"
      aria-label="Open on GitHub"
      onClick={(e) => e.stopPropagation()}
    >
      ↗
    </a>
  );
}

interface Props {
  subjectKey: string;
  /** GitHub page; defaults to the one for `subjectKey`. */
  url?: string | null;
  children: ReactNode;
  className?: string | undefined;
  title?: string | undefined;
}

/**
 * Link to a subject. When the inbox has it, the link is its app path and a plain click opens it in
 * place; otherwise the link opens GitHub in a new tab. The ↗ icon after it always opens GitHub.
 */
export function SubjectLink({ subjectKey, url, children, className, title }: Props) {
  const dispatch = useAppDispatch();
  const listed = useAppSelector((state) => subjectSection(state, subjectKey) !== null);
  const githubUrl = url ?? githubUrlForKey(subjectKey);
  const onClick = (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (!isPlainClick(e)) return;
    if (dispatch(navigate(openSubject(subjectKey)))) e.preventDefault();
  };
  const linkClass = `${styles.link} ${className ?? ""}`;
  const link = listed ? (
    <a className={linkClass} href={pathForSelection(subjectKey)} title={title} onClick={onClick}>
      {children}
    </a>
  ) : githubUrl !== null ? (
    <a className={linkClass} href={githubUrl} target="_blank" rel="noopener noreferrer" title={title} onClick={onClick}>
      {children}
    </a>
  ) : (
    <button type="button" className={linkClass} title={title} onClick={onClick}>
      {children}
    </button>
  );
  if (githubUrl === null) return link;
  return (
    <span className={styles.wrap}>
      {link}
      <GitHubIcon url={githubUrl} />
    </span>
  );
}

import { linkify } from '@/lib/linkify';

/**
 * Free text written by an organiser: line breaks kept, web addresses made
 * clickable, long ones wrapped inside the container. Links open in a new tab
 * and carry nofollow/ugc because we don't vouch for them.
 */
export function LinkedText({ text, className = '' }: { text: string; className?: string }) {
  return (
    <p className={`whitespace-pre-line wrap-anywhere ${className}`}>
      {linkify(text).map((part, i) =>
        part.href ? (
          <a
            key={i}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            className="font-medium text-coral-deep underline underline-offset-2"
          >
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}

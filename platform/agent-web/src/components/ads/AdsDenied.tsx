/** Раздел недоступен: что случилось и куда вернуться. */
export default function AdsDenied({ text, href, link }: { text: string; href?: string; link?: string }) {
  return (
    <div className="mads-denied">
      <p>{text}</p>
      {href && (
        <a href={href} className="mcat-btn mcat-btn--quiet">
          {link}
        </a>
      )}
    </div>
  );
}

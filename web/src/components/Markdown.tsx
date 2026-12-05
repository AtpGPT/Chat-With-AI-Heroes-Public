import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkCjkStrong } from "../lib/remark-cjk-strong.ts";

const components: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // Images in AI text would load remote URLs that the page's CSP blocks anyway; show the alt text instead.
  img: ({ alt }) => <span className="md-img-alt">{alt ? `［画像：${alt}］` : "［画像］"}</span>,
  table: ({ node: _node, ...props }) => (
    <div className="md-table-wrap">
      <table {...props} />
    </div>
  ),
};

const plugins = [remarkGfm, remarkCjkStrong];

/** AI text as Markdown. Raw HTML is never rendered; react-markdown also strips unsafe link protocols. */
export const Markdown = memo(function Markdown({ text, className = "md" }: { text: string; className?: string }) {
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={plugins} components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
});

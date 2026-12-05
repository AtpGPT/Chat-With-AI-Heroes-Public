import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {LocalLogin} from "./LocalLogin.tsx";
import {EditionFrame} from "./components/EditionFrame.tsx";
import { App } from "./App.tsx";
import { applyAnswerFont, readAnswerFont, initializeStorage } from "./lib/storage.ts";
import "./styles.css";

const encodedPreviewData=document.querySelector<HTMLMetaElement>('meta[name="heroes-preview-data"]')?.content;
const previewData=encodedPreviewData===undefined?undefined:decodeURIComponent(encodedPreviewData);

async function start(){
await initializeStorage();
applyAnswerFont(readAnswerFont());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EditionFrame dataDir={previewData}><LocalLogin><App /></LocalLogin></EditionFrame>
  </StrictMode>,
);

}
void start().catch(()=>{document.getElementById('root')!.textContent='画面の設定を読み込めません。アプリを正常に閉じ、もう一度開いてください。';});

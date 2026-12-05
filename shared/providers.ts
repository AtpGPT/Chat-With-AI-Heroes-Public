import type { ApiProvider, Vendor } from "./types.ts";
/**
 * 4.0.0：2つの枠。内部の識別子（gpt／claude）は 3.x の記録・試験との互換のため残し、画面と AI への指示では
 * API_1／API_2 と呼ぶ。どの接続先・モデルを差し込むかは設定（settings.cli.gpt／claude）で決める。
 */
export const PROVIDERS: readonly { vendor: Vendor; label: string; keyName: string }[] = [
  { vendor: "gpt", label: "APIキー1", keyName: "API_1" },
  { vendor: "claude", label: "APIキー2", keyName: "API_2" },
];
export const VENDORS: readonly Vendor[] = PROVIDERS.map((provider) => provider.vendor);
export const DEFAULT_PAIR: readonly Vendor[] = ["gpt", "claude"];
export const vendorLabel = (vendor: Vendor): string => PROVIDERS.find((provider) => provider.vendor === vendor)!.keyName;
export const keyNameOf = (vendor: Vendor): string => PROVIDERS.find((provider) => provider.vendor === vendor)!.keyName;
export const isVendor = (value: unknown): value is Vendor => VENDORS.includes(value as Vendor);
export function peerOf(vendor: Vendor, participants: readonly Vendor[] = DEFAULT_PAIR): Vendor {
  if (participants.length !== 2 || new Set(participants).size !== 2 || !participants.includes(vendor) || !participants.every(isVendor)) throw new Error("異なる2種類の参加AIを指定してください");
  return participants.find((item) => item !== vendor)!;
}

/** 4.x：接続先。Anthropic／OpenAI とも実APIで確認済み（個々のモデルの対応は別）。 */
export const API_PROVIDERS: readonly ApiProvider[] = ["anthropic", "openai"];
/** Confirmed base IDs; their date-shaped snapshots share the same capabilities. */
export const OPENAI_STRUCTURED_MODELS: readonly string[] = ["gpt-6-luna", "gpt-5.4-mini"];
export function confirmedOpenAIModel(model:string):string|null {
  const base=model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return OPENAI_STRUCTURED_MODELS.includes(base)?base:null;
}
export const API_PROVIDER_LABELS: Readonly<Record<ApiProvider, string>> = { anthropic: "Anthropic（Claude）", openai: "OpenAI（GPT）" };
export const isApiProvider = (value: unknown): value is ApiProvider => API_PROVIDERS.includes(value as ApiProvider);

/** Adapter capabilities are separate from model-specific abilities we cannot verify. */
export function providerModelCapabilities(vendor:Vendor,model=''):{vendor:Vendor;model:string|null;text:boolean;structuredReview:boolean;modelSpecificFeatures:'unverified'} {
  return {vendor,model:model||null,text:true,structuredReview:false,modelSpecificFeatures:'unverified'};
}

/** Display names are separate from the established AI prompt labels and key-file names. */
export const displayVendorLabel=(vendor:Vendor):string=>PROVIDERS.find(p=>p.vendor===vendor)!.label;
const STRUCTURED_MODEL_RE=/^claude-(fable-5|mythos-(5|preview)|opus-(4-[5-8]|5)|sonnet-(4-[56]|5)|haiku-(4-5|5-5))(?![0-9])/;
export function supportsStructuredOutput(cli:{provider:ApiProvider;model:string}):boolean{return cli.provider==='anthropic'?STRUCTURED_MODEL_RE.test(cli.model):cli.provider==='openai'&&confirmedOpenAIModel(cli.model)!==null;}

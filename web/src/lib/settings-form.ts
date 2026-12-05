import type {Settings} from '../../../shared/types.ts';
import {VENDORS} from '../../../shared/providers.ts';
/** Immediate switches are saved separately; old form drafts cannot overwrite them. */
export function settingsFormPayload(settings:Settings) {
 const result=structuredClone(settings) as any;
 // 交互レビューのプリセットは専用の欄で保存する。古い設定フォームから上書きしない。
 delete result.reviewLoop;
 // 4.0.0: the slots (API_1/API_2) and the key file are saved on the 「AI接続」 page, never from this form.
 for(const vendor of VENDORS)delete result.cli[vendor];
 delete result.cli.keyFile;
 return result;
}

// The door's settings part: the injection switch — a row for Edit (unless shown read-only), a line
// for a reader. A switch saves at once (like the tool switches' rows); its refusal stands below it.

import { Stack } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	type ThingSettingsProps,
	SwitchRow,
	useAction,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { DoorSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["inject"] as const;

/** The injection switch: a row for Edit (unless shown read-only), a line for a reader. */
export function DoorSettings({ held, readOnly }: ThingSettingsProps<typeof DoorSettingsKind, typeof SETTINGS_READ>) {
	const inject = useWatch(held.can.read?.inject);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const { t } = useMessages(messages);
	// Nothing held yet, or the read tick not granted: draw nothing (the face shows its own rows around it).
	if (inject === undefined) return null;
	return (
		<Stack data-door-settings gap="xxSmall">
			<SwitchRow
				checked={inject}
				disabled={action.pending}
				data={{ "data-switch": "inject" }}
				label={t("injectLabel")}
				description={t("injectLine")}
				onChange={edit === undefined ? undefined : (on) => action.run((ctx) => edit.setInject({ inject: on }, ctx))}
			/>
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
		</Stack>
	);
}
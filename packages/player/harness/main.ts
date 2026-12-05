import { Blueprint } from "@ce/contracts";
import raw from "../../contracts/fixtures/tiny-blueprint.json";
import { mountPlayer } from "../src/index";
import twoRoom from "../test/fixtures/two-room-mystery.json";

// Default: the two-room mystery. `?fixture=tiny` loads the original single-room blueprint.
const tiny = new URLSearchParams(location.search).get("fixture") === "tiny";
const el = document.getElementById("game");
if (!el) throw new Error("missing #game");
el.style.cssText =
  "width:640px;height:480px;display:flex;align-items:center;justify-content:center";
const handle = await mountPlayer(el, Blueprint.parse(tiny ? raw : twoRoom));
(window as unknown as { __HANDLE__?: unknown }).__HANDLE__ = handle;

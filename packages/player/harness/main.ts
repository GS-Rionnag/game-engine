import { Blueprint } from "@ce/contracts";
import raw from "../../contracts/fixtures/tiny-blueprint.json";
import { mountPlayer } from "../src/index";

const el = document.getElementById("game");
if (!el) throw new Error("missing #game");
el.style.cssText = "width:640px;height:480px";
const handle = await mountPlayer(el, Blueprint.parse(raw));
(window as unknown as { __HANDLE__?: unknown }).__HANDLE__ = handle;

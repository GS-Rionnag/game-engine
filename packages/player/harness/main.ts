import { Blueprint } from "@ce/contracts";
import raw from "../../contracts/fixtures/tiny-blueprint.json";
import { mountPlayer } from "../src/index";

const el = document.getElementById("game");
if (!el) throw new Error("missing #game");
await mountPlayer(el, Blueprint.parse(raw));

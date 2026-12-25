import Actor, { getStatDescription, findBestNameMatch, Stat, getRole } from "./actors/Actor";
import { Emotion, EMOTION_MAPPING } from "./actors/Emotion";
import { getStatRating, MODULE_TEMPLATES, STATION_STAT_PROMPTS, StationStat } from "./Module";
import { Stage } from "./Stage";
import { v4 as generateUuid } from 'uuid';

export enum SkitType {
    BEGINNING = 'BEGINNING',
    INTRO_CHARACTER = 'INTRO CHARACTER',
    VISIT_CHARACTER = 'VISIT CHARACTER',
    ROLE_ASSIGNMENT = 'ROLE ASSIGNMENT',
    FACTION_INTRODUCTION = 'FACTION INTRODUCTION',
    FACTION_INTERACTION = 'FACTION INTERACTION',
    NEW_MODULE = 'NEW MODULE',
    RANDOM_ENCOUNTER = 'RANDOM ENCOUNTER',
    ENTER_CRYO = 'ENTER CRYO',
    EXIT_CRYO = 'EXIT CRYO',
    DIRECTOR_MODULE = 'DIRECTOR MODULE',
}

export interface Outcome {
    type: 'actorStat' | 'stationStat' | 'roleChange' | 'factionChange' | 'factionReputation' | 'newModule' | 'newOutfit' | 'movement' | 'newActor';
    actorId?: string; // Required for actorStat, roleChange, factionChange, newOutfit, and movement
    stat?: Stat | StationStat; // Required for actorStat
    amount?: number; // Required for actorStat
    role?: string; // Required for roleChange (role name or '' for None)
    factionId?: string; // Required for factionChange ('' for PARC), factionReputation, and movement (destination faction ID)
    moduleId?: string; // Required for movement (destination module ID)
    module?: { id: string; moduleName: string; roleName: string; description: string }; // Required for new module
    outfit?: { id: string; actorId: string; outfitName: string; description: string }; // Required for new outfit
    actor?: { name: string; personality: string, locationId: string, factionId?: string }; // Required for newActor
}

export interface ScriptEntry {
    speakerId?: string;
    speaker: string;
    message: string;
    speechUrl: string; // URL of TTS audio
    actorEmotions?: {[key: string]: Emotion}; // actor name -> emotion string
    endScene?: boolean; // Whether this entry marks a scene end
    movements?: {[actorId: string]: string}; // actor ID -> new module ID
    outfitChanges?: {[actorId: string]: string}; // actor ID -> new outfit ID
    moveToModuleId?: string; // Optional ID of a module that the scene moves to as of this entry.
    outcomes?: Outcome[]; // Optional array of outcomes of this script entry, which can include stat changes, role/faction changes, or new modules/appearances.
}

export interface SkitData {
    id?: string;
    type: SkitType;
    moduleId: string;
    actorId?: string;
    initialActorLocations?: {[actorId: string]: string}; // Initial actor locations at the start of the skit.
    initialActorOutfits?: {[actorId: string]: string}; // Initial actor outfits at the start of the skit.
    script: ScriptEntry[];
    generating?: boolean;
    currentIndex?: number;
    context: any;
    summary?: string;
    outcomes?: Outcome[]; // Outcomes on the skit are implied results if the skit is ended after the current chunk of script. If the skit is continued or ended before the current final entry, these outcomes are discarded.

}

// Tags parsed from a script entry, by name, before being resolved against game state.
interface RawTagSet {
    expressions: { actor: string; mood: string }[];
    appearances: { actor: string; outfit: string }[];
    movements: { actor: string; destination: string }[];
    outcomes: Outcome[];
}

interface RawEntryRevision extends RawTagSet {
    index?: number;
    message?: string;
}

interface RawEntry extends RawTagSet {
    index?: number;
    speaker: string;
    speakerId?: string;
    message: string;
}

function emptyTagSet(): RawTagSet {
    return { expressions: [], appearances: [], movements: [], outcomes: [] };
}

function tagSetOf(source: RawTagSet): RawTagSet {
    return { expressions: source.expressions, appearances: source.appearances, movements: source.movements, outcomes: source.outcomes };
}

function splitRawEntriesByLineBreaks(rawEntries: RawEntry[]): RawEntry[] {
    const splitEntries: RawEntry[] = [];

    for (const entry of rawEntries) {
        const messageLines = (entry.message || '')
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line.length > 0);

        if (messageLines.length <= 1) {
            splitEntries.push(entry);
            continue;
        }

        splitEntries.push({
            ...entry,
            message: messageLines[0]
        });

        for (let i = 1; i < messageLines.length; i++) {
            splitEntries.push({
                ...emptyTagSet(),
                speaker: entry.speaker,
                speakerId: entry.speakerId,
                message: messageLines[i]
            });
        }
    }

    return splitEntries;
}

export function generateSkitTypePrompt(skit: SkitData, stage: Stage, continuing: boolean): string {
    const actor = stage.getSave().actors[skit.actorId || ''];
    const module = stage.getSave().layout.getModuleById(skit.moduleId || '');
    const faction = stage.getSave().factions[skit.context.factionId || ''];
    const notHereText = 'This communication is being conducted via remote video link; no representative is physically present on the station. ';
    switch (skit.type) {
        case SkitType.BEGINNING:
            return !continuing ?
                `This scene introduces the beginning of the story, as the holographic StationAide™, ${stage.getSave().aide.name}, resurrects the player, ` +
                `${stage.getSave().player.name} from their echo chamber aboard the otherwise-abandoned PARC station ` +
                `and declares the player to be the new Director of said station. ${stage.getSave().aide.name} has been keeping the station stable but was unable to take on patients without a Director, ` +
                `so they are relieved to have someone take on the role once more and eager to get back to the business of rehabilitation. This scene must end before bringing any additional patients aboard; ` +
                `this process is handled via a separate game mechanic.` :
                `Continue this introductory scene, expanding on the initial situation and context as the holographic StationAide™, ${stage.getSave().aide.name}, ` +
                `welcomes the newly reconstituted ${stage.getSave().player.name} and names them the new Director of the otherwise-abandoned PARC. ` +
                `${stage.getSave().aide.name} should explain the PARC's core premise of bringing back characters from dead timelines and rehabilitating them. ` +
                `The holographic aide was unable to take on patients without a Director, so they are eager to get back to business, echofusing new patients and helping them find their place in this universe. ` +
                `Once the concept is established, use a "[SUMMARY]" tag to summarize the scene before moving on. This scene must end before bringing any additional patients aboard; ` +
                `this process is handled via a separate game mechanic; use the "[SUMMARY]" tag to summarize the events of this intro and end the scene before that occurs.`;
        case SkitType.INTRO_CHARACTER:
            return !continuing ? 
                `This scene will introduce a new character, ${actor.name}, fresh from their echo chamber. ${actor.name} will have no knowledge of this universe. Establish their personality and possibly some motivations.` :
                `Continue the introduction of ${actor.name}, expanding on their personality or motivations.`;
        case SkitType.VISIT_CHARACTER:
            return !continuing ?
                `This scene depicts the player's visit with ${actor.name} in ${actor.name}'s quarters, which have been redecorated to match ${actor.name}'s style (${actor.style}). Bear in mind that ${actor.name} is from another universe, and may be unaware of details of this one. ` +
                    `Potentially explore ${actor.name}'s thoughts, feelings, or troubles in this intimate setting.` :
                `Continue this scene with ${actor.name}, potentially exploring their thoughts, feelings, or troubles in this intimate setting.`;
        case SkitType.RANDOM_ENCOUNTER:
            // Create a random plot suggestion for the encounter; choose a random present character as central
            const presentCharacters = Object.values(stage.getSave().actors).filter(a => {a.locationId === skit.moduleId && !a.factionId});
            const centralCharacter = presentCharacters.length > 0 ? presentCharacters[Math.floor(Math.random() * presentCharacters.length)] : null;
            const offStationCharacters = Object.values(stage.getSave().actors).filter(a => a.isOffSite(stage.getSave()) && !a.factionId);
            const offStationCharacter = offStationCharacters.length > 0 ? offStationCharacters[Math.floor(Math.random() * offStationCharacters.length)] : null;
            const plotSuggestions = [
                // If off-station character has been gone a couple days, they could return (perhaps unexpectedly)
                (offStationCharacter ? `${offStationCharacter.name}, who has been away on assignment, might be scheduled to return now (or perhaps is returning unexpectedly early). This scene may feature discussion about their return or depict the actual moment of return.` : null),
                // If it's been a few days since 'birth' and this character has no role nd there are muliple open roles, this character may express an interestin in an unfilledd position:
                (centralCharacter && (stage.getSave().layout.getModulesWhere(module => module.ownerId === centralCharacter.id && module.type !== 'quarters').length === 0) && (stage.getSave().day - (stage.getSave().timeline?.find(event => event.skit?.actorId === centralCharacter.id && event.skit?.type === SkitType.INTRO_CHARACTER)?.day || stage.getSave().day) >= 3) ?
                    `Having been aboard the PARC for a few days now, ${centralCharacter.name} may express an interest in taking on one of the unoccupied module roles aboard the station; consider whether any of the current options make sense: ${stage.getSave().layout.getModulesWhere(module => module.type !== 'quarters' && !module.ownerId).map(module => `${module.getAttribute('role')} (${module.getAttribute('name')})`).join(', ')}. ` : null),
                // The character could express an interest in an unowned module (if there are some unowned modules)
                (centralCharacter && Object.keys(MODULE_TEMPLATES).some(moduleType => stage.getSave().layout.getModulesWhere(module => module.type === moduleType).length === 0) ?
                    `${centralCharacter.name} may express an interest in adding a module that the PARC is currently missing; consider whether any of these options make sense: ${Object.keys(MODULE_TEMPLATES).filter(moduleType => stage.getSave().layout.getModulesWhere(module => module.type === moduleType).length === 0).map(moduleType => `${MODULE_TEMPLATES[moduleType].name}`).join(', ')}. ` : null),
                // If some faction is active and friendly, maybe talk about them:
                (Object.values(stage.getSave().factions).some(faction => faction.active && faction.reputation >= 3) ?
                    `Discuss the PARC's current relationships with ${Object.values(stage.getSave().factions).find(faction => faction.active && faction.reputation >= 3)?.name || 'an active and friendly faction'}, and any potential offers or missions that might be available to patients aboard the station.` : null),
                // If some station stat is high, maybe have an event that reflects that while pushing it downward:
                (Object.values(StationStat).some(stat => (stage.getSave().stationStats?.[stat] || 3) >= 7) ?
                    `An event occurs that reflects the PARC's high ${Object.values(StationStat).find(stat => (stage.getSave().stationStats?.[stat] || 3) >= 7) || 'Systems'} stat, but also threatens to lower it.` :  '') +
                // If some station stat is low, maybe have an event that reflects that while pushing it up:
                (Object.values(StationStat).some(stat => (stage.getSave().stationStats?.[stat] || 3) <= 3) ?
                    `An event occurs that reflects the PARC's low ${Object.values(StationStat).find(stat => (stage.getSave().stationStats?.[stat] || 3) <= 3) || 'Morale'} stat, but also offers an opportunity to raise it.` :  ''),
                // If there is another patient on the PARC maybe focus on centralCharacter's relationhip or thoughts on them:
                (centralCharacter && Object.values(stage.getSave().actors).filter(actor => actor.origin === 'patient').length > 1 ?
                    `Explore ${centralCharacter.name}'s thoughts or feelings about other patients aboard the PARC, such as ${Object.values(stage.getSave().actors).filter(actor => actor.origin === 'patient' && actor.id !== centralCharacter.id).map(actor => actor.name)[0]}.` : null), 
                // Generic suggestion:
                `Explore the setting and what might arise from this unexpected meeting.`
            ].filter(s => s !== null);
            const randomSuggestion = plotSuggestions.length > 0 ? plotSuggestions[Math.floor(Math.random() * plotSuggestions.length)] : 'Explore the setting and what might arise from this unexpected meeting.';

            return !continuing ?
                `This scene depicts a chance encounter in the ${module?.getAttribute('name') || 'unknown'} module${module?.ownerId ? ` which has been redecorated to suit ${stage.getSave().actors[module.ownerId]?.name || 'its owner'}'s style (${stage.getSave().actors[module.ownerId]?.style})` : ''}. ` +
                `Bear in mind that patients are from another universe, and may be unaware of details of this one. ` +
                    randomSuggestion :
                `Continue this chance encounter in the ${module?.getAttribute('name') || 'unknown'} module. ${randomSuggestion}.`;
        case SkitType.ROLE_ASSIGNMENT:
            return !continuing ?
                `This scene depicts an exchange between the player and ${actor.name}, following the player's decision to newly assign ${actor.name} to the role of ${skit.context.role || 'something new'} in the ${module?.getAttribute('name') || 'unknown'} module. ` +
                    `Bear in mind ${actor.name}'s personality, stats, and experience within this setting (or lack thereof) as you portray their reaction and to this new role. ` :
                `Continue this scene with ${actor.name}, potentially exploring their thoughts or feelings toward their new role.`;
        case SkitType.NEW_MODULE:
            return !continuing ?
                `This scene depicts an exchange between the player and some of the patients regarding the opening of a new module, the ${module?.getAttribute('name') || 'unknown'}. ` :
                `Continue this scene, exploring the crew's thoughts or feelings toward this latest addition to the PARC.`;
        case SkitType.FACTION_INTRODUCTION:
            return (!continuing ?
                `This scene introduces a new faction that would like to do business with the Director and PARC: ${faction?.name || 'a secret organization'}. ` +
                notHereText +
                `Describe this new faction's appearance, motivations, and initial interactions with the player Director and other characters present in the Comms module (if any). ` :
                `This is an introductory scene for ${faction?.name || 'a secret organization'}. ` +
                notHereText);
        case SkitType.FACTION_INTERACTION:
            return (!continuing ?
                `This scene depicts an interaction between the Director and a faction that does business with the PARC: ${faction?.name || 'a secret organization'}. ` +
                notHereText :
                `Continue this scene between the Director and a representative for ${faction?.name || 'a secret organization'}'s. ` + 
                notHereText);
        case SkitType.ENTER_CRYO:
            return `This scene depicts the Director's decision to place ${actor.name} into cryogenic stasis in the Cryo Bank module. ` +
                `Explore ${actor.name}'s thoughts and feelings about this process, as well as any final exchanges with the player or other characters present. ` +
                `The decision will not be reversed during this skit; it is a foregone conclusion.`;
        case SkitType.EXIT_CRYO:
            return `This scene depicts the Director's decision to awaken ${actor.name} from cryogenic stasis after ${skit.context.days} days. ` +
                `Explore ${actor.name}'s thoughts and feelings about this process and their absence, as well as any initial exchanges with the player or other characters present. `;
        case SkitType.DIRECTOR_MODULE:
            return `This scene takes place in the Director's personal module. This scene could encompass all manner of interactions, from introspective moments alone to exchanges with other characters. `;
        default:
            return '';
    }
}

const XML_INDENT = '  ';

function escapeXmlText(text: string): string {
    return (text || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decodeXmlEntities(text: string): string {
    return (text || '')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&apos;/gi, '\'')
        .replace(/&#39;/g, '\'')
        .replace(/&amp;/gi, '&');
}

/** Return the inner text of every (non-nested) <tagName>...</tagName> element within a block, case-insensitively. */
function extractElements(block: string, tagName: string): string[] {
    const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}\\s*>`, 'gi');
    const results: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(block)) !== null) {
        results.push(match[1]);
    }
    return results;
}

/** Return the decoded, trimmed inner text of the first <tagName> element within a block, or '' if absent. */
function extractElement(block: string, tagName: string): string {
    const first = extractElements(block, tagName)[0];
    return first === undefined ? '' : decodeXmlEntities(first).trim();
}

function xmlElement(tagName: string, ...children: string[]): string {
    return `<${tagName}>${children.join('')}</${tagName}>`;
}

function formatSignedAmount(amount?: number): string {
    const value = amount || 0;
    return `${value >= 0 ? '+' : ''}${value}`;
}

function resolveActorName(actorId: string | undefined, stage?: Stage): string {
    if (!actorId) return 'Unknown Character';
    if (actorId === 'player') return stage?.getSave().player.name || 'Player';
    return stage?.getSave().actors[actorId]?.name || actorId;
}

function resolveFactionName(factionId: string | undefined, stage?: Stage): string {
    if (!factionId) return 'PARC';
    return stage?.getSave().factions[factionId]?.name || factionId;
}

/** Resolve a module or faction ID into the name the LLM would use as a movement destination. */
function resolveLocationName(locationId: string | undefined, stage?: Stage): string {
    if (!locationId) return 'Unknown';
    const module = stage?.getSave().layout.getModuleById(locationId);
    if (module) {
        if (module.type === 'quarters') {
            const owner = module.ownerId ? stage?.getSave().actors[module.ownerId] : undefined;
            return owner ? `${owner.name}'s quarters` : 'Vacant quarters';
        }
        return module.getAttribute('name') || module.type || locationId;
    }
    return stage?.getSave().factions[locationId]?.name || locationId;
}

function formatOutcomeElement(outcome: Outcome, stage?: Stage): string | null {
    switch (outcome.type) {
        case 'actorStat':
            if (!outcome.stat) return null;
            return xmlElement('StatChange',
                xmlElement('Actor', resolveActorName(outcome.actorId, stage)),
                xmlElement('Stat', String(outcome.stat)),
                xmlElement('Amount', formatSignedAmount(outcome.amount)));
        case 'stationStat':
            if (!outcome.stat) return null;
            return xmlElement('StationStatChange',
                xmlElement('Stat', String(outcome.stat)),
                xmlElement('Amount', formatSignedAmount(outcome.amount)));
        case 'factionReputation':
            return xmlElement('FactionReputation',
                xmlElement('Faction', resolveFactionName(outcome.factionId, stage)),
                xmlElement('Amount', formatSignedAmount(outcome.amount)));
        case 'factionChange':
            return xmlElement('FactionChange',
                xmlElement('Actor', resolveActorName(outcome.actorId, stage)),
                xmlElement('Faction', resolveFactionName(outcome.factionId, stage)));
        case 'roleChange': {
            const roleName = outcome.role && outcome.role.trim().length > 0 ? outcome.role : 'None';
            return xmlElement('RoleChange',
                xmlElement('Actor', resolveActorName(outcome.actorId, stage)),
                xmlElement('Role', roleName));
        }
        case 'movement':
            return xmlElement('Movement',
                xmlElement('Actor', resolveActorName(outcome.actorId, stage)),
                xmlElement('Destination', resolveLocationName(outcome.factionId || outcome.moduleId, stage)));
        case 'newModule':
            if (!outcome.module?.moduleName || !outcome.module?.roleName || !outcome.module?.description) return null;
            return xmlElement('NewModule',
                xmlElement('Name', outcome.module.moduleName),
                xmlElement('Role', outcome.module.roleName),
                xmlElement('Description', escapeXmlText(outcome.module.description)));
        case 'newOutfit':
            if (!outcome.outfit?.outfitName || !outcome.outfit?.description) return null;
            return xmlElement('NewAppearance',
                xmlElement('Actor', resolveActorName(outcome.actorId || outcome.outfit.actorId, stage)),
                xmlElement('Name', outcome.outfit.outfitName),
                xmlElement('Description', escapeXmlText(outcome.outfit.description)));
        case 'newActor': {
            if (!outcome.actor?.name || !outcome.actor?.personality || !outcome.actor?.locationId) return null;
            return xmlElement('NewCharacter',
                xmlElement('Name', outcome.actor.name),
                xmlElement('Location', resolveLocationName(outcome.actor.locationId, stage)),
                xmlElement('Faction', outcome.actor.factionId ? resolveFactionName(outcome.actor.factionId, stage) : 'None'),
                xmlElement('Description', escapeXmlText(outcome.actor.personality)));
        }
        default:
            return null;
    }
}

/** Render a script entry in the XML entry format used for prompting and parsing. */
function formatScriptEntryXml(entry: ScriptEntry, stage?: Stage, index?: number): string {
    const speakerName = /^narrator$/i.test(entry.speaker || '') ? 'Narrator' :
        (stage?.getSave().actors[entry.speakerId || '']?.name || (entry.speakerId === 'player' ? stage?.getSave().player.name : '') || entry.speaker || 'Narrator');
    const children: string[] = [];
    if (index !== undefined) children.push(xmlElement('Index', String(index)));
    children.push(xmlElement('Content', escapeXmlText(entry.message)));
    children.push(xmlElement('Speaker', speakerName));
    Object.entries(entry.actorEmotions || {}).forEach(([actorName, emotion]) => {
        children.push(xmlElement('Expression', xmlElement('Actor', actorName), xmlElement('Mood', emotion)));
    });
    Object.entries(entry.outfitChanges || {}).forEach(([actorId, outfitId]) => {
        const actor = stage?.getSave().actors?.[actorId];
        const outfit = actor?.outfits.find(o => o.id === outfitId);
        if (actor && outfit) {
            children.push(xmlElement('Appearance', xmlElement('Actor', actor.name), xmlElement('Outfit', outfit.name)));
        }
    });
    if (entry.moveToModuleId) {
        children.push(xmlElement('Movement', xmlElement('Actor', 'Scene'), xmlElement('Destination', resolveLocationName(entry.moveToModuleId, stage))));
    }
    Object.entries(entry.movements || {}).forEach(([actorId, destinationId]) => {
        // Actors carried along by a scene move are implied by the Scene movement element.
        if (entry.moveToModuleId && destinationId === entry.moveToModuleId) return;
        children.push(xmlElement('Movement', xmlElement('Actor', resolveActorName(actorId, stage)), xmlElement('Destination', resolveLocationName(destinationId, stage))));
    });
    (entry.outcomes || []).forEach(outcome => {
        const element = formatOutcomeElement(outcome, stage);
        if (element) children.push(element);
    });
    return `${XML_INDENT}<Entry>\n${children.map(child => `${XML_INDENT}${XML_INDENT}${child}`).join('\n')}\n${XML_INDENT}</Entry>`;
}

function formatScriptEntriesXml(entries: ScriptEntry[], stage?: Stage, includeIndices: boolean = false): string {
    return `<Entries>\n${entries.map((entry, index) => formatScriptEntryXml(entry, stage, includeIndices ? index + 1 : undefined)).join('\n')}\n</Entries>`;
}

function buildScriptLog(skit: SkitData, additionalEntries: ScriptEntry[] = [], stage?: Stage): string {
    const entries = [...(skit.script || []), ...additionalEntries];
    return entries.length > 0 ? formatScriptEntriesXml(entries, stage) : '(None so far)';
}

/**
 * Resolve the current scene module ID at a point in the script.
 * @param skit - The skit data
 * @param upToIndex - Process entries up to (but not including) this index. -1 means process all.
 */
function getCurrentSceneModuleId(skit: SkitData, upToIndex: number = -1): string {
    let currentSceneModuleId = skit.moduleId;
    const endIndex = Math.min(skit.script.length, upToIndex === -1 ? skit.script.length : upToIndex);

    for (let i = 0; i < endIndex; i++) {
        const entry = skit.script[i];
        if (entry?.moveToModuleId) {
            currentSceneModuleId = entry.moveToModuleId;
        }
    }

    return currentSceneModuleId;
}

/**
 * Helper function to determine the current set of actors present in a module at a given script index.
 * Walks through the script from the beginning, applying movement changes.
 * @param skit - The skit data
 * @param moduleId - The module to check presence in (defaults to skit.moduleId)
 * @param upToIndex - Process script entries up to (but not including) this index. -1 means process all.
 * @returns Set of actor IDs currently present in the module
 */
function getCurrentActorsInScene(skit: SkitData, moduleId?: string, upToIndex: number = -1): Set<string> {
    const targetModuleId = moduleId || getCurrentSceneModuleId(skit, upToIndex);
    // Start with initial actor locations
    const currentLocations = {...(skit.initialActorLocations || {})};
    const endIndex = Math.min(skit.script.length, upToIndex === -1 ? skit.script.length : upToIndex);
    
    // Apply movements from script entries
    for (let i = 0; i < endIndex; i++) {
        const entry = skit.script[i];
        if (entry?.movements) {
            Object.entries(entry.movements).forEach(([actorId, newLocationId]) => {
                currentLocations[actorId] = newLocationId;
            });
        }
    }
    
    // Return actors at the target module
    const presentActors = new Set<string>();
    Object.entries(currentLocations).forEach(([actorId, locationId]) => {
        if (locationId === targetModuleId) {
            presentActors.add(actorId);
        }
    });
    
    return presentActors;
}

/**
 * Build a map of actorId -> current location at a point in the script.
 */
function getCurrentActorLocations(skit: SkitData, upToIndex: number = -1): {[actorId: string]: string} {
    const currentLocations = {...(skit.initialActorLocations || {})};
    const endIndex = Math.min(skit.script.length, upToIndex === -1 ? skit.script.length : upToIndex);

    for (let i = 0; i < endIndex; i++) {
        const entry = skit.script[i];
        if (entry?.movements) {
            Object.entries(entry.movements).forEach(([actorId, newLocationId]) => {
                currentLocations[actorId] = newLocationId;
            });
        }
    }

    return currentLocations;
}

/**
 * Build a map of actorId -> current outfit at a point in the script.
 */
function getCurrentActorOutfits(skit: SkitData, stage: Stage, upToIndex: number = -1): {[actorId: string]: string} {
    const currentOutfits = {
        ...Object.values(stage.getSave().actors).reduce((acc, actor) => {
            acc[actor.id] = actor.outfitId;
            return acc;
        }, {} as {[actorId: string]: string}),
        ...(skit.initialActorOutfits || {})
    };
    const endIndex = Math.min(skit.script.length, upToIndex === -1 ? skit.script.length : upToIndex);

    for (let i = 0; i < endIndex; i++) {
        const entry = skit.script[i];
        if (entry?.outfitChanges) {
            Object.entries(entry.outfitChanges).forEach(([actorId, outfitId]) => {
                currentOutfits[actorId] = outfitId;
            });
        }
    }

    return currentOutfits;
}

/**
 * Build a map of actorName -> current emotion at a point in the script.
 */
function getCurrentActorEmotions(skit: SkitData, upToIndex: number = -1): {[actorName: string]: Emotion} {
    // All actors start neutral; map can be initialized empty.
    const currentEmotions = {} as {[actorName: string]: Emotion};
    const endIndex = Math.min(skit.script.length, upToIndex === -1 ? skit.script.length : upToIndex);
    for (let i = 0; i < endIndex; i++) {
        const entry = skit.script[i];
        if (entry?.actorEmotions) {
            Object.entries(entry.actorEmotions).forEach(([actorName, emotion]) => {
                currentEmotions[actorName] = emotion;
            });
        }
    }

    return currentEmotions;
}

/** Resolve a module name (as written by the LLM) to a module ID. */
function resolveModuleByName(destinationName: string, stage: Stage): string | null {
    const modules = stage.getLayout().getModulesWhere(m => !!m.getAttribute('name'));
    const candidates = modules.flatMap(m => [
        { name: m.getAttribute('name') || '', module: m },
        { name: `${m.getAttribute('name') || ''} ${m.type}`.trim(), module: m }
    ]).filter(candidate => candidate.name.length > 0);
    return findBestNameMatch(destinationName, candidates)?.module.id || null;
}

/**
 * Resolve a movement destination for an actor into a module or faction ID.
 * @param actor - The actor who is moving
 * @param destinationName - The destination as written by the LLM (module name, faction name, quarters, "Here", etc.)
 * @param stage - The Stage object for accessing save data and layout
 * @param skit - The current skit data
 * @param currentSceneModuleId - The module the scene is currently set in (used for "Here")
 * @returns A module or faction ID, or null if the destination could not be resolved
 */
function resolveMovementDestination(actor: Actor, destinationName: string, stage: Stage, skit: SkitData, currentSceneModuleId?: string): string | null {
    const allActors: Actor[] = Object.values(stage.getSave().actors);
    const trimmedDestination = destinationName.trim();
    const lowerDestination = trimmedDestination.toLowerCase();
    let destinationId = '';

    const quartersMatch = /^(.+?)'s\s+quarters$/i.exec(trimmedDestination);
    if (quartersMatch) {
        // Specific character's quarters
        const quartersOwnerName = quartersMatch[1].trim();
        const quartersOwner = findBestNameMatch(quartersOwnerName, allActors);
        if (quartersOwner) {
            const quartersModule = stage.getLayout().getModulesWhere(m =>
                m.type === 'quarters' && m.ownerId === quartersOwner.id
            )[0];
            if (quartersModule) {
                destinationId = quartersModule.id;
            } else {
                console.warn(`${quartersOwner.name} has no quarters assigned`);
            }
        } else {
            console.warn(`Could not find quarters owner: ${quartersOwnerName}`);
        }
    } else if (lowerDestination.endsWith('quarters') || ['home', 'their room', 'another module', 'elsewhere'].includes(lowerDestination)) {
        // Character's own quarters (if they have any)
        const ownQuarters = stage.getLayout().getModulesWhere(m =>
            m.type === 'quarters' && m.ownerId === actor.id
        )[0];
        if (ownQuarters) {
            destinationId = ownQuarters.id;
        } else {
            console.warn(`${actor.name} has no quarters assigned`);
        }
    } else if (lowerDestination === 'parc') {
        // Move to comms by default for vague "station" references
        destinationId = stage.getSave().layout.getModulesWhere(module => module.type === 'comms')[0]?.id || skit.moduleId || '';
    } else if (['here', 'this module', 'this location', 'this area', 'current module'].includes(lowerDestination)) {
        destinationId = currentSceneModuleId || getCurrentSceneModuleId(skit, -1) || skit.moduleId || '';
    } else {
        const moduleId = resolveModuleByName(trimmedDestination, stage);
        if (moduleId) {
            destinationId = moduleId;
        } else {
            // If no module found, check if it matches a faction name using best match logic
            const matchingFaction = findBestNameMatch(trimmedDestination, Object.values(stage.getSave().factions));
            if (matchingFaction) {
                destinationId = matchingFaction.id;
                console.log(`Movement detected: ${actor.name} leaves to faction ${matchingFaction.name} (${matchingFaction.id})`);
            } else {
                console.warn(`Could not find module or faction matching: ${trimmedDestination}`);
            }
        }
    }

    if (destinationId && !stage.getSave().factions[destinationId]) {
        console.log(`Movement detected: ${actor.name} moves to ${trimmedDestination} (${destinationId})`);
    }

    return destinationId || null;
}

// Weird place for this because I'm using it all over.
export function buildPromptSegment(title: string, content: string) {
    return content.trim() ? `${title}: [\n${content.trim()}\n]\n\n` : '';
}

export function buildEventHistory(stage: Stage, depth: number) {
    let pastEvents = stage.getSave().timeline || [];
    pastEvents = pastEvents.filter((v, index) => index > (pastEvents.length || 0) - depth);

    if (pastEvents.length === 0) {
        return '';
    }
    return pastEvents.map((v, index) =>  {
                if (v.skit) {
                    const module = stage.getSave().layout.getModuleById(v.skit.moduleId || '');
                    const moduleOwner = module?.ownerId ? stage.getSave().actors[module.ownerId] : null;
                    const moduleDescription = module ? (module.type === 'quarters' && moduleOwner ? `${moduleOwner.name}'s quarters` : `the ${module.getAttribute('name')}`) : 'an unknown location';
                    return ((!v.skit.summary || index == pastEvents.length - 1) ?
                        (`\n\nScript of Scene in ${moduleDescription} (${stage.getSave().day - v.day}) days ago:\n` +
                        `${buildScriptLog(v.skit, [], stage)}`) :
                        (`\n\nSummary of scene in ${moduleDescription} (${stage.getSave().day - v.day}) days ago:\n` + v.skit.summary)
                        )
                } else {
                    return `\n\nAction ${stage.getSave().day - v.day} days ago: ${v.description || ''}`;
                }
    }).join('');
}

export function buildSkitPrompt(skit: SkitData, stage: Stage, historyLength: number, instruction: string): string {
    const playerName = stage.getSave().player.name;
    const save = stage.getSave();

    // Initialize skit with all actor locations if this is the first generation
    if (skit.script.length === 0) {
        skit.initialActorLocations = {};
        skit.initialActorOutfits = {};
        Object.values(save.actors).forEach(a => {
            skit.initialActorLocations![a.id] = a.locationId;
            skit.initialActorOutfits![a.id] = a.outfitId;
        });
    }

    const currentActorOutfitIds = getCurrentActorOutfits(skit, stage, -1);

    // Determine present and absent actors for this moment in the skit (as of the last entry in skit.script):
    const currentSceneModuleId = getCurrentSceneModuleId(skit, -1);
    const presentActorIds = getCurrentActorsInScene(skit, currentSceneModuleId, -1);
    const presentPatients = Object.values(save.actors).filter(a => presentActorIds.has(a.id));
    const absentPatients = Object.values(save.actors).filter(a => !presentActorIds.has(a.id) && save.aide.actorId != a.id && !['cryo', 'dead'].includes(a.locationId) && !a.isOffSite(save));
    const cryoPatients = Object.values(save.actors).filter(a => a.locationId === 'cryo');
    const awayPatients = Object.values(save.actors).filter(a => !a.factionId && a.isOffSite(save));

    // Update participation counts if this is the start of the skit
    if (skit.script.length === 0) {
        // Increment participation count for present actors
        presentPatients.forEach(a => {
            a.participations = (a.participations || 0) + 1;
        });
    }

    const historyPrompt = buildEventHistory(stage, historyLength);
    const module = save.layout.getModuleById(currentSceneModuleId || '');
    const moduleOwner = module?.ownerId ? save.actors[module.ownerId] : null;
    const faction = skit.context.factionId ? save.factions[skit.context.factionId] : null;
    const factionRepresentative = faction ? save.actors[faction.representativeId || ''] : null;
    const stationAide = save.actors[save.aide.actorId || ''];

    let fullPrompt = `{{messages}}` +
        buildPromptSegment('Premise', `This is a sci-fi visual novel game set on a space station that resurrects and rehabilitates patients who died in other universes' apocalypses: ` +
        `the Post-Apocalypse Rehabilitation Center. ` +
        `The thrust of the game positions the player character, ${playerName}, as the Director of the PARC station, interacting with patients and crew as they navigate this complex futuristic universe together. ` +
        `The PARC is an isolated station near a black hole, from which it pulls and reconstitutes the echoes of apocalypse victims. It serves as both sanctuary and containment for its diverse inhabitants, who hail from various alternate realities. ` +
        `${playerName} is the only non-patient aboard the station (although they may hire patients on as crew or staff); as a result, the station may feel a bit lonely or alienating at times. ` +
        `Much of the day-to-day maintenance and operation of the station is automated by the station's AI, ${save.aide.name || 'StationAide™'}, and various drones, enabling ${playerName} to focus on patient care and rehabilitation.`) +
        buildPromptSegment('Narrative Tone', save.tone || stage.TONE_MAP['Original']) +
        buildPromptSegment('Station Stats', save.stationStats ? (
            Object.values(StationStat).map(stat => `  ${stat} (${save.stationStats?.[stat] || 3}): ${STATION_STAT_PROMPTS[stat][getStatRating(save.stationStats?.[stat] || 3)]}`).join('\n')
        ) : '') +
        (
            // If module is a quarters, present it as "Owner's quarters" or "vacant quarters": module type otherwise.
            buildPromptSegment('Modules and Crew Roles', save.layout.getModulesWhere(module => true).map(module => module.type == 'quarters' ? 
                (module.ownerId ? `  ${save.actors[module.ownerId]?.name || 'Unknown'}'s Quarters` : '  Vacant Quarters') : 
                `  ${module.getAttribute('name')} ${module.getAttribute('role') ? `(${module.getAttribute('role')} : ${module.ownerId ? `${save.actors[module.ownerId]?.name || 'Unknown'}` : 'None'})` : ''}`).join('\n'))
        ) +
        buildPromptSegment(`${playerName}'s profile`, save.player.description) +
        (stationAide ? buildPromptSegment('StationAide™ profile', (presentActorIds.has(stationAide.id) ? `The holographic StationAide™ ${stationAide.name} is active in the scene.` : `\n\nThe holographic StationAide™ ${stationAide.name} remains absent from the scene unless summoned.`) + `\n${stationAide.profile}`) : '') +
        // List non-present characters for reference; just need description and profile:
        buildPromptSegment('Absent Characters (Available to Add)', absentPatients.map(actor => {
            // Roll name and current location
            const roleModule = stage.getLayout().getModulesWhere((m: any) => 
                m && m.type !== 'quarters' && m.ownerId === actor.id
            )[0];
            const module = save.layout.getModuleById(actor.locationId);
            const locationString = module ? (module.type === 'quarters' ? (module.ownerId === actor.id ? ' Their Quarters' : (`${save.actors[module.ownerId || ''] || 'Someone'}'s Quarters`)) : module.getAttribute('name')) : 'Unknown';
            const currentOutfitId = currentActorOutfitIds[actor.id] || actor.outfitId;
            const currentOutfit = actor.getOutfitById(currentOutfitId);
            const otherOutfits = actor.outfits.filter(o => o.id !== currentOutfitId && o.emotionPack['neutral']);
            return `  ${actor.name}\n    Current Appearance (${currentOutfit.name}): ${actor.getDescription(currentOutfitId)}\n` +
                (otherOutfits.length > 0 ? `    Other Appearances: ${otherOutfits.map(o => o.name).join(', ')}\n` : '') +
                `    Profile: ${actor.profile}\n    Role: ${roleModule?.getAttribute('role') || 'Patient'}\n    Location: ${locationString}`;
        }).join('\n')) +
        // List away characters for reference; just need description and profile:
        buildPromptSegment('Off-Station Characters (On Assignment Away from the PARC)', awayPatients.map(actor => {
            // Just role name and faction on loan to
            const roleModule = stage.getLayout().getModulesWhere((m: any) => 
                m && m.type !== 'quarters' && m.ownerId === actor.id
            )[0];
            const atFaction = save.factions[actor.locationId];
            const currentOutfitId = currentActorOutfitIds[actor.id] || actor.outfitId;
            const currentOutfit = actor.getOutfitById(currentOutfitId);
            return `  ${actor.name}\n    Current Appearance (${currentOutfit.name}): ${actor.getDescription(currentOutfitId)}\n` +
                // (otherOutfits.length > 0 ? `    Other Appearances: ${otherOutfits.map(o => o.name).join(', ')}\n` : '') + // Unnecessary for absent characters
                `    Profile: ${actor.profile}\n    Role: ${roleModule?.getAttribute('role') || 'Patient'}\n    On Assignment to: ${atFaction?.name || 'Unknown Faction'}`;
        }).join('\n')) +
        
        // List cryo characters for reference; just need description and profile:
        buildPromptSegment('Cryo Frozen Characters (Absolutely Unavailable)', cryoPatients.map(actor => {
            const entranceEvent = stage.getSave().timeline?.find(event => event.skit?.actorId === actor.id && event.skit?.type === SkitType.ENTER_CRYO);
            const entranceDate = entranceEvent ? entranceEvent.day : stage.getSave().day;
            const currentOutfitId = currentActorOutfitIds[actor.id] || actor.outfitId;
            const currentOutfit = actor.getOutfitById(currentOutfitId);
            return `  ${actor.name}\n    Current Appearance (${currentOutfit.name}): ${actor.getDescription(currentOutfitId)}\n` +
                // (otherOutfits.length > 0 ? `    Other Appearances: ${otherOutfits.map(o => o.name).join(', ')}\n` : '') + // Unnecessary for cryo characters
                `    Profile: ${actor.profile}\n    Days in Cryo: ${save.day - entranceDate}`;
        }).join('\n')) +

        // List stat meanings, for reference:
        buildPromptSegment('Stat Explanations', Object.values(Stat).map(stat => `${stat.toUpperCase()}: ${getStatDescription(stat)}`).join('\n')) +
        
        buildPromptSegment('Scene Prompt', `${generateSkitTypePrompt(skit, stage, skit.script.length > 0)}\n`) +
        (faction ? buildPromptSegment(`${faction.name} Details`, `${faction.name} Details: ${faction.description}\n${faction.name} Aesthetic:\n  ${faction.visualStyle}` +
            (factionRepresentative ? `\n${faction?.name || 'The faction'}'s representative, ${factionRepresentative.name}, appears on-screen. Their description: ${factionRepresentative.getDescription(currentActorOutfitIds[factionRepresentative.id] || factionRepresentative.outfitId)}` :
                'They have no designated liaison for this communication; any characters introduced during this scene will be transient.')) : '') +
        (faction ? buildPromptSegment(`${faction.name} Relationship`, `This skit may explore the nature of this faction's relationship with an intentions for the Director, the PARC, or its patients. ` +
            `Typically, this and other factions contact the PARC to express interest in making offers for resources, information, or patients. ` +
            `The faction could have a temporary job to offer a patient, or suggest an exchange of resources or favors. Or they could have a permanent role in mind for an ideal candidate patient. ` +
            `If a patient is already on-loan to this faction, use this opportunity to update the Director on their status, depict the patient's return, or convert them to a permanent placement with the faction. ` +
            `Remember to use appropriate tags when moving characters on- or off-station in the skit. `) : '') +

        buildPromptSegment(`Known Factions`, `${Object.values(stage.getSave().factions).filter(faction => faction.active && faction.reputation > 0).map(faction => `${faction.name}: ${faction.getReputationDescription()}`).join('\n  ')}`) +
        ((historyLength > 0 && historyPrompt) ? 
                // Include last few skit scripts for context and style reference; use summary except for most recent skit or if no summary.
                buildPromptSegment('Recent Events and Skits', historyPrompt) : '') +
        (module ? buildPromptSegment('Current Module', `The following scene is set in ` +
            `${module.type === 'quarters' ? `${moduleOwner ? `${moduleOwner.name}'s` : 'a vacant'} quarters` : 
            `the ${module.getAttribute('name') || 'Unknown'}`}. ${module.getAttribute('skitPrompt') || 'No description available.'}`) : '') +
        // List characters who are here, along with full stat details:
        buildPromptSegment('Present Characters (Currently in the Scene)', `${presentPatients.map(actor => {
            const roleModule = stage.getLayout().getModulesWhere((m: any) => 
                m && m.type !== 'quarters' && m.ownerId === actor.id
            )[0];
            const birthDay = save.timeline?.find(event => event.skit?.actorId === actor.id && event.skit?.type === SkitType.INTRO_CHARACTER)?.day || save.day;
            const currentOutfitId = currentActorOutfitIds[actor.id] || actor.outfitId;
            const currentOutfit = actor.getOutfitById(currentOutfitId);
            const otherOutfits = actor.outfits.filter(o => o.id !== currentOutfitId && o.emotionPack['neutral']);
            return `  ${actor.name}\n    Current Appearance (${currentOutfit.name}): ${actor.getDescription(currentOutfitId)}\n` +
                (otherOutfits.length > 0 ? `    Other Appearances: ${otherOutfits.map(o => o.name).join(', ')}\n` : '') +
                `    Profile: ${actor.profile}\n    Character Arc: ${actor.characterArc || 'Undetermined'}\n    Days Aboard: ${save.day - birthDay}\n` +
                (roleModule ? `    Role: ${roleModule.getAttribute('role') || 'Patient'} (${actor.heldRoles[roleModule.getAttribute('role') || 'Patient'] || 0} days)\n` : '') +
                `    Role Description: ${roleModule?.getAttribute('roleDescription') || 'This character has no assigned role aboard the PARC. They are to focus upon their own needs.'}\n` +
                `    Stats:\n      ${Object.entries(actor.stats).map(([stat, value]) => `${stat}: ${value}`).join(', ')}`}).join('\n')}`) +
        `\n${instruction}`;
    return fullPrompt;
}

function buildOutcomeTagRules(exampleActor: string): string {return `\n#Character Stat Changes:#\n` +
                            `Identify any changes to character stats implied by an entry. For each change, include an element in the following format:\n` +
                            `<StatChange><Actor>characterName</Actor><Stat>statName</Stat><Amount>+value</Amount></StatChange>\n` +
                            `Where Stat is the name of the stat to be changed, and Amount is the amount to increase or decrease the stat by (positive or negative). ` +
                            `Use one StatChange element per stat; multiple StatChange elements can be included in a single entry.\n` +
                            `Full Examples:\n` +
                            `<StatChange><Actor>${exampleActor}</Actor><Stat>brawn</Stat><Amount>+1</Amount></StatChange>\n` +
                            `<StatChange><Actor>${exampleActor}</Actor><Stat>lust</Stat><Amount>-1</Amount></StatChange>\n` +

                            `\n#Station Stat Changes:#\n` +
                            `Identify any changes to PARC station stats implied or indicated by an entry. Ignore content that simply illustrates the current stats, ` +
                            `and instead focus on changes or developments in the PARC's situation or operations. For each change, include an element in the following format:\n` +
                            `<StationStatChange><Stat>statName</Stat><Amount>+value</Amount></StationStatChange>\n` +
                            `Where Stat is the name of the station stat to be changed, and Amount is the amount to increase or decrease the stat by (positive or negative). ` +
                            `Use one StationStatChange element per stat.\n` +
                            `Full Examples:\n` +
                            `<StationStatChange><Stat>Systems</Stat><Amount>+2</Amount></StationStatChange>\n` +
                            `<StationStatChange><Stat>Security</Stat><Amount>-1</Amount></StationStatChange>\n` +

                            `\n#Faction Reputation Changes:#\n` +
                            `Identify any changes to the PARC's reputation with factions implied by an entry. For each change, include an element in the following format:\n` +
                            `<FactionReputation><Faction>factionName</Faction><Amount>+value</Amount></FactionReputation>\n` +
                            `Where Faction is the name of the faction with whom the PARC's reputation is changing, and Amount is the amount to increase or decrease the reputation by (positive or negative). ` +
                            `Reputation is a value between 1 and 10, representing the faction's opinion of the PARC, and changes are incremental. If the faction is cutting ties with the PARC, provide a large negative value. ` +
                            `Multiple FactionReputation elements can be provided if, for instance, improving in the esteem of one faction inherently reduces the opinion of a rival.\n` +
                            `Full Examples:\n` +
                            `<FactionReputation><Faction>Stellar Concord</Faction><Amount>+1</Amount></FactionReputation>\n` +
                            `<FactionReputation><Faction>Shadow Syndicate</Faction><Amount>-2</Amount></FactionReputation>\n` +

                            `\n#Character Faction Change:#\n` +
                            `If a character has changed faction affiliations in an entry, include an element in the following format:\n` +
                            `<FactionChange><Actor>characterName</Actor><Faction>factionName or PARC</Faction></FactionChange>\n` +
                            `Where Faction is the name of the faction the character has joined, or "PARC" if they have left a faction to join the station itself.\n` +
                            `Full Examples:\n` +
                            `<FactionChange><Actor>${exampleActor}</Actor><Faction>Stellar Concord</Faction></FactionChange>\n` +
                            `<FactionChange><Actor>${exampleActor}</Actor><Faction>PARC</Faction></FactionChange>\n` +
                            `This element indicates an official change in allegiance/affiliation/ownership/possession of the named character. ` +
                            `Consider this element when the script depicts: ` +
                            `\n - A patient taking a permanent position with a faction.` +
                            `\n - A faction representative defecting to the PARC.` +
                            `\n - A character being formally recruited or dismissed.` +
                            `\n - A character being sold to or imprisoned by a faction.\n` +

                            `\n#Character Role Change:#\n` +
                            `If a character's role on the station changes as a result of an entry (e.g., a patient has been assigned to a staff position), include an element in the following format:\n` +
                            `<RoleChange><Actor>characterName</Actor><Role>roleName</Role></RoleChange>\n` +
                            `Where Role is the name of the new role assigned to the character.\n` +
                            `Full Examples:\n` +
                            `<RoleChange><Actor>${exampleActor}</Actor><Role>Liaison</Role></RoleChange>\n` +
                            `<RoleChange><Actor>${exampleActor}</Actor><Role>None</Role></RoleChange>\n` +
                            `The role name must directly match an existing role defined by the station's current modules (or "None," if a character's role is being removed).\n` +

                            `\n#New Module Definition:#\n` +
                            `If the content involves the conception or design of a new module for the station ` +
                            `(e.g., a character requests a specific new space, or a new role is being established which requires a dedicated workspace, or a character discusses plans for a new module), ` +
                            `this element defines the proposed module name and a new crew role to go with it; both the name and role must be distinct from existing modules and roles.\n` +
                            `<NewModule><Name>moduleName</Name><Role>roleName</Role><Description>briefDescription</Description></NewModule>\n` +
                            `Full Examples:\n` +
                            `<NewModule><Name>MedBay</Name><Role>Medic</Role><Description>A small medical bay equipped for basic treatments and check-ups.</Description></NewModule>\n` +
                            `<NewModule><Name>Lounge</Name><Role>Social Coordinator</Role><Description>A comfortable lounge area for relaxation and socialization among staff and patients.</Description></NewModule>\n` +
                            `This element allows the game engine to create new modules dynamically based on scene events, expanding the station's capabilities and accommodating new character roles as needed.\n` +

                            `\n#New Appearance Definition:#\n` +
                            `If the content establishes a new look for a character (for example, a marked physical change) or suggests the need for an alternative appearance (such as a new uniform)—which is not represented in their current "Other Appearances" list—, include this element for each new look:\n` +
                            `<NewAppearance><Actor>characterName</Actor><Name>appearanceName</Name><Description>physicalDescription</Description></NewAppearance>\n` +
                            `Full Example:\n` +
                            `<NewAppearance><Actor>${exampleActor}</Actor><Name>Mission Armor</Name><Description>Reinforced tactical plating over a dark undersuit with compact shoulder lights and weathered gloves.</Description></NewAppearance>\n` +
                            `The Description should focus on concise physical details, including intrinsic character details: body type, skin tone, hair style, eye color, etc., in addition to clothing elements and accessories.\n` +

                            `\n#New Character Definition:#\n` +
                            `If the content introduces a new character to the story, include an element in the following format:\n` +
                            `<NewCharacter><Name>characterName</Name><Location>moduleName or factionName</Location><Faction>factionName or None</Faction><Description>briefDescription</Description></NewCharacter>\n` +
                            `Full Example:\n` +
                            `<NewCharacter><Name>Alex Mercer</Name><Location>Some Faction Name</Location><Faction>Some Faction Name</Faction><Description>A resourceful engineer with a knack for improvisation, sporting a rugged look with short-cropped hair and a perpetual five o'clock shadow.</Description></NewCharacter>\n` +
                            `This element allows the game engine to create new characters dynamically based on scene events, expanding the cast and introducing new dynamics to the story as needed. ` +
                            `Location is often a faction or module where the character is initially present. Faction indicates whether the character belongs to one of the established factions rather than to the PARC; use "None" for PARC characters.` +

                            `\n\n` +
                            `Outcome elements should be a fair representation of the content's direct or implied events. ` +
                            `Bear in mind the somewhat abstract nature of character and station stats when determining reasonable changes. ` +
                            `All stats (station and character) exist on a scale of 1-10, with 1 being the lowest and 10 being the highest possible value; ` +
                            `typically, changes should be minor (+/- 1 or 2) at a time, unless something dramatic occurs.`};

function buildCueElementRules(): string {
    return `Each script entry is an <Entry> element within a single <Entries> root element. Every entry contains a <Content> element (the narrative prose and dialogue for that entry) ` +
        `and a <Speaker> element (the name of the character speaking or acting in the entry, or "Narrator" for general narration). ` +
        `Within the same entry, after Content and Speaker, you may include these special cue elements to trigger desired behaviors in the game engine. ` +
        `\n\n#Expression Element:#\n` +
            `Expression elements should be used to indicate visible emotional shifts in a character's appearance using a single-word mood. Recognized moods: ${Object.values(Emotion).join(', ')}.\n` +
            `<Expression><Actor>characterName</Actor><Mood>mood</Mood></Expression>` +
        `\n\n#Appearance Element:#\n` +
            `Appearance elements should be used when a character changes outfit or appearance. ` +
            `When establishing a character at the beginning of a scene or when moving them to this location with a Movement element, ` +
            `give special consideration to the inclusion of an Appearance element to explicitly call out an appropriate look. ` +
            `The Outfit must be found under the specified character—either their current appearance or one of their listed alternatives.\n` +
            `<Appearance><Actor>characterName</Actor><Outfit>appearanceName</Outfit></Appearance>` +
        `\n\n#Movement Element:#\n` +
            `A Movement element must be used when an Absent Character enters the scene, a present character leaves or moves to a different module on the station, ` +
            `or when a character moves to another faction, abstractly representing any faction mission or time away. ` +
            `If "Scene" is used as the Actor, it indicates that the scene itself is moving to a different location, and all present characters are moving with it.\n` +
            `<Movement><Actor>characterName or Scene</Actor><Destination>locationName or factionName or Here or Another module</Destination></Movement>` +
        `\n\n#Text Style Tags:#\n` +
            `Within Content, special style keywords can be included in square brackets to indicate that the surrounded text should be styled in a particular way, such as shouting or whispering.\n` +
            `The game engine will style recognized tags appropriately. An empty tag ([]) resets the text style to default. All known styles:\n` +
            `arcane - Adorned with mystical symbols and a shimmering effect, ideal for magical or mysterious dialogue.\n` +
            `burn - Smoldering, flickering effect, conveying heat or destruction.\n` +
            `flutter - A light, airy effect with gentle movement, perfect for whimsical or romantic moments.\n` +
            `glitch - Digital distortion and static effects, ideal for technological malfunctions or cyberpunk text.\n` +
            `hologram - A glowing scanline effect for AI or digital communications.\n` +
            `quake - Shaking text, indicating fear, danger, shock, or instability.\n` +
            `shine - A radiant glow and sparkling effect, perfect for moments of awe, beauty, or revelation.\n` +
            `shout - A bold, larger font and a bright color, conveying loudness or intensity.\n` +
            `sigh - A soft, fading effect, ideal for sighs, tiredness, or resignation.\n` +
            `spooky - Wavy, bouncy text, ideal for moments of suspense, eeriness, or simply awe.\n` +
            `tears - A watery effect and soft colors, evoking sadness or emotional vulnerability.\n` +
            `whisper - A smaller, italicized font with a muted color, suggesting secrecy or softness.\n` +
            `zalgo - Accented with archaic symbols and corrupted effects, often used for horror or demonic themes.\n` +
            `[styleName]Text to be styled[]` +
        `\n\n#Cue Notes:#\n` +
        `For all Movement elements, the Destination should be the name of an existing module (e.g., 'Comms', 'Infirmary', 'Lounge'), a character's quarters (e.g., 'Susan's quarters' or just 'quarters' for their own), or simply "Here" to move to the scene's location or "Another module" to leave this area. ` +
        `If a faction name is used as the Destination, it indicates that the character is departing from the PARC itself, typically to visit a faction or engage in a mission or job on that faction's behalf (use the faction name as the destination, even when the job is not "at" the faction). ` +
        `The game engine relies upon Movement elements to update character locations and visually display character presence in scenes, so it is essential to use these elements when Absent Characters enter the scene, Present Characters leave, or the scene itself relocates. ` +
        `Cue and outcome elements are not presented to users, so the narrative Content should also organically mention characters entering, exiting, or relocating.`;
}

function shouldPreserveUnprocessedTag(rawTag: string): boolean {
    // Keep empty reset tags (`[]`) and single-word text style tags (e.g. `[shout]`).
    return rawTag.length === 0 || /^\w+$/.test(rawTag);
}

function stripNonStyleTags(text: string): string {
    return text.replace(/\[([^\]]*)\]/g, (fullTag, rawTag) =>
        shouldPreserveUnprocessedTag(rawTag.trim()) ? fullTag : ''
    );
}

function normalizeContent(text: string): string {
    let content = decodeXmlEntities(text).replace(/[“”]/g, '"').replace(/[‘’]/g, '\'');
    // Remove leading or trailing spaces inside [] tags, then drop any bracketed tags that aren't text style tags.
    content = content.replace(/\[\s*(.*?)\s*\]/g, '[$1]');
    return stripNonStyleTags(content)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0)
        .join('\n');
}

function parseAmount(text: string): number {
    return parseInt((text || '').replace(/[^\d+\-]/g, ''), 10) || 0;
}

function matchStat<T extends string>(statNameRaw: string, values: T[]): T | undefined {
    const statKey = (statNameRaw || '').toLowerCase().trim();
    if (!statKey) return undefined;
    return values.find(s => s.toLowerCase() === statKey || s.toLowerCase().includes(statKey) || statKey.includes(s.toLowerCase()));
}

function parseOutcomeElements(entryBlock: string, stage: Stage, skit: SkitData): Outcome[] {
    const save = stage.getSave();
    const allActors: Actor[] = Object.values(save.actors);
    const allFactions = Object.values(save.factions);
    const outcomes: Outcome[] = [];

    for (const block of extractElements(entryBlock, 'StatChange')) {
        const actorName = extractElement(block, 'Actor');
        const matchedActor = findBestNameMatch(actorName, allActors);
        const stat = matchStat(extractElement(block, 'Stat'), Object.values(Stat));
        const amount = parseAmount(extractElement(block, 'Amount'));
        if (matchedActor && stat && amount !== 0) {
            outcomes.push({ type: 'actorStat', actorId: matchedActor.id, stat, amount });
        } else {
            console.warn(`Discarding StatChange element (actor: ${actorName} -> ${matchedActor?.name || 'none'}, stat: ${stat || 'none'}, amount: ${amount})`);
        }
    }

    for (const block of extractElements(entryBlock, 'StationStatChange')) {
        const stat = matchStat(extractElement(block, 'Stat'), Object.values(StationStat));
        const amount = parseAmount(extractElement(block, 'Amount'));
        if (stat && amount !== 0) {
            outcomes.push({ type: 'stationStat', stat, amount });
        } else {
            console.warn(`Discarding StationStatChange element (stat: ${stat || 'none'}, amount: ${amount})`);
        }
    }

    for (const block of extractElements(entryBlock, 'FactionReputation')) {
        const factionName = extractElement(block, 'Faction');
        const matchedFaction = findBestNameMatch(factionName, allFactions);
        const amount = parseAmount(extractElement(block, 'Amount'));
        if (matchedFaction && amount !== 0) {
            outcomes.push({ type: 'factionReputation', factionId: matchedFaction.id, amount });
        } else {
            console.warn(`Discarding FactionReputation element (faction: ${factionName} -> ${matchedFaction?.name || 'none'}, amount: ${amount})`);
        }
    }

    for (const block of extractElements(entryBlock, 'FactionChange')) {
        const matchedActor = findBestNameMatch(extractElement(block, 'Actor'), allActors);
        const factionName = extractElement(block, 'Faction');
        if (!matchedActor) continue;
        if (['PARC', 'NONE', ''].includes(factionName.toUpperCase())) {
            outcomes.push({ type: 'factionChange', actorId: matchedActor.id, factionId: '' });
        } else {
            const matchedFaction = findBestNameMatch(factionName, allFactions);
            if (matchedFaction) {
                outcomes.push({ type: 'factionChange', actorId: matchedActor.id, factionId: matchedFaction.id });
            } else {
                console.warn(`Discarding FactionChange element; unknown faction: ${factionName}`);
            }
        }
    }

    for (const block of extractElements(entryBlock, 'RoleChange')) {
        const matchedActor = findBestNameMatch(extractElement(block, 'Actor'), allActors);
        const roleNameRaw = extractElement(block, 'Role');
        if (!matchedActor) continue;
        const currentRole = getRole(matchedActor, save);
        const matchedRole = findBestNameMatch(roleNameRaw, save.layout.getModulesWhere(m => true).map(m => ({ name: m.getAttribute('role') || '' })));
        const newRole = ['NONE', 'PATIENT', 'OCCUPANT'].includes(roleNameRaw.toUpperCase()) ? '' : matchedRole?.name || '';
        if (currentRole !== newRole) {
            outcomes.push({ type: 'roleChange', actorId: matchedActor.id, role: newRole });
        }
    }

    for (const block of extractElements(entryBlock, 'NewModule')) {
        const moduleName = extractElement(block, 'Name');
        const roleName = extractElement(block, 'Role');
        const description = extractElement(block, 'Description');
        if (!moduleName || !roleName || !description) continue;
        console.log(`Parsing new module definition: Module Name: ${moduleName}, Role Name: ${roleName}, Description: ${description}`);
        const similarModule = findBestNameMatch(moduleName, Object.values(MODULE_TEMPLATES).map(m => ({ name: m.name })));
        // Currently, allow for duplicate roles. Only block non-roles.
        const similarRole = findBestNameMatch(roleName, [{ name: 'NONE' }, { name: 'NOT APPLICABLE' }, { name: 'N/A' }]);
        if (!similarModule && !similarRole) {
            outcomes.push({
                type: 'newModule',
                module: { id: generateUuid(), moduleName, roleName, description }
            });
        } else {
            console.log(`Something too similar: ${similarModule ? `Module: ${similarModule.name}` : ''} ${similarRole ? `Role: ${similarRole.name}` : ''}`);
        }
    }

    for (const block of extractElements(entryBlock, 'NewAppearance')) {
        const matchedActor = findBestNameMatch(extractElement(block, 'Actor'), allActors);
        const appearanceName = extractElement(block, 'Name');
        const appearanceDescription = extractElement(block, 'Description');
        if (!matchedActor || !appearanceName || !appearanceDescription) continue;
        const similarOutfit = findBestNameMatch(appearanceName, matchedActor.outfits.map(outfit => ({ name: outfit.name })));
        if (!similarOutfit) {
            outcomes.push({
                type: 'newOutfit',
                actorId: matchedActor.id,
                outfit: { id: generateUuid(), actorId: matchedActor.id, outfitName: appearanceName, description: appearanceDescription }
            });
        }
    }

    for (const block of extractElements(entryBlock, 'NewCharacter')) {
        const characterName = extractElement(block, 'Name');
        const locationName = extractElement(block, 'Location');
        const factionInput = extractElement(block, 'Faction');
        const personality = extractElement(block, 'Description');
        if (!characterName || !personality) continue;
        console.log(`Parsing new character definition: Character Name: ${characterName}, Location Name: ${locationName}, Personality: ${personality}`);

        // Reject obvious duplicates by name against the current cast.
        const similarActor = findBestNameMatch(characterName, [...allActors, { name: save.player.name, id: 'player' }]);
        if (similarActor) {
            console.log(`Too similar character name found for new character element: ${similarActor.name}`);
            continue;
        }

        let locationId = '';
        const modules = stage.getLayout().getModulesWhere(m => !!m.getAttribute('name'));
        const modulesWithAliases = modules.flatMap(module => [
            { name: module.getAttribute('name') || '', module },
            { name: module.type || '', module },
            { name: `${module.getAttribute('name') || ''} ${module.type}`.trim(), module }
        ]).filter(candidate => candidate.name.trim().length > 0);
        const matchedModule = findBestNameMatch(locationName, modulesWithAliases);
        if (matchedModule) {
            locationId = matchedModule.module.id;
        } else if (['HERE', 'THIS MODULE', 'CURRENT MODULE', 'THIS LOCATION'].includes(locationName.toUpperCase())) {
            locationId = getCurrentSceneModuleId(skit, -1) || skit.moduleId || '';
        } else {
            // Faction IDs are valid location IDs.
            locationId = findBestNameMatch(locationName, allFactions)?.id || '';
        }
        if (!locationId) {
            console.log(`No location match for new character element: ${locationName}`);
            continue;
        }

        let factionId = '';
        if (!['PARC', 'NONE', 'NA', 'N/A', ''].includes(factionInput.toUpperCase())) {
            const matchedFaction = save.factions[factionInput] || findBestNameMatch(factionInput, allFactions);
            factionId = matchedFaction?.id || '';
            // If a faction is provided, it must resolve to a valid faction.
            if (!factionId) {
                console.log(`Failed to resolve faction for new character element: ${factionInput}`);
                continue;
            }
        }

        outcomes.push({
            type: 'newActor',
            actor: { name: characterName, personality, locationId, factionId }
        });
    }

    return outcomes;
}

function parseSkitOutcomes(text: string, stage: Stage, skit: SkitData): Outcome[] {
    const outcomes = parseOutcomeElements(text, stage, skit);
    const actors: Actor[] = Object.values(stage.getSave().actors);
    const locations = getCurrentActorLocations(skit);

    for (const block of extractElements(text, 'Movement')) {
        const actorName = extractElement(block, 'Actor');
        if (/^scene$/i.test(actorName)) continue;
        const actor = findBestNameMatch(actorName, actors);
        if (!actor) {
            console.warn(`Discarding skit movement for unknown actor: ${actorName}`);
            continue;
        }
        const destinationName = extractElement(block, 'Destination');
        const destinationId = resolveMovementDestination(actor, destinationName, stage, skit);
        if (!destinationId) continue;
        if (destinationId === (locations[actor.id] || actor.locationId)) continue;

        const factionId = stage.getSave().factions[destinationId] ? destinationId : undefined;
        const moduleId = factionId ? undefined : destinationId;
        outcomes.push({ type: 'movement', actorId: actor.id, ...(factionId ? { factionId } : { moduleId }) });
    }

    return outcomes;
}

function parseRawTagSet(entryBlock: string, stage: Stage, skit: SkitData): RawTagSet {
    const pairs = (tagName: string, firstChild: string, secondChild: string) =>
        extractElements(entryBlock, tagName)
            .map(inner => ({ first: extractElement(inner, firstChild), second: extractElement(inner, secondChild) }))
            .filter(pair => pair.first && pair.second);
    return {
        expressions: pairs('Expression', 'Actor', 'Mood').map(pair => ({ actor: pair.first, mood: pair.second })),
        appearances: pairs('Appearance', 'Actor', 'Outfit').map(pair => ({ actor: pair.first, outfit: pair.second })),
        movements: pairs('Movement', 'Actor', 'Destination').map(pair => ({ actor: pair.first, destination: pair.second })),
        outcomes: parseOutcomeElements(entryBlock, stage, skit)
    };
}

/** Parse complete <Entry> blocks from an LLM response. Incomplete (truncated) entries are dropped. */
function parseEntriesXml(text: string, stage: Stage, skit: SkitData): RawEntry[] {
    return extractElements(text, 'Entry').map(block => {
        const indexText = extractElement(block, 'Index');
        const index = indexText ? parseInt(indexText, 10) : NaN;
        const speakerRaw = extractElement(block, 'Speaker');
        return {
            ...parseRawTagSet(block, stage, skit),
            index: Number.isNaN(index) ? undefined : index,
            speaker: !speakerRaw || /^narrator$/i.test(speakerRaw) ? 'NARRATOR' : speakerRaw,
            message: normalizeContent(extractElements(block, 'Content')[0] || '')
        };
    });
}

function parseEntryRevisions(text: string, stage: Stage, skit: SkitData): RawEntryRevision[] {
    return extractElements(text, 'Entry').map(block => {
        const indexText = extractElement(block, 'Index');
        const index = indexText ? parseInt(indexText, 10) : NaN;
        const content = extractElements(block, 'Content')[0];
        return {
            ...parseRawTagSet(block, stage, skit),
            index: Number.isNaN(index) ? undefined : index,
            ...(content !== undefined ? { message: normalizeContent(content) } : {})
        };
    });
}

function mergeByActor<T extends { actor: string }>(base: T[], revised: T[]): T[] {
    const merged = [...base];
    for (const item of revised) {
        const existing = findBestNameMatch(item.actor, merged.map(existingItem => ({ name: existingItem.actor, item: existingItem })));
        const existingIndex = existing ? merged.indexOf(existing.item) : -1;
        if (existingIndex >= 0) {
            merged[existingIndex] = item;
        } else {
            merged.push(item);
        }
    }
    return merged;
}

function outcomeKey(outcome: Outcome): string {
    switch (outcome.type) {
        case 'actorStat': return `actorStat:${outcome.actorId || ''}:${String(outcome.stat || '')}`;
        case 'stationStat': return `stationStat:${String(outcome.stat || '')}`;
        case 'factionReputation': return `factionReputation:${outcome.factionId || ''}`;
        case 'factionChange': return `factionChange:${outcome.actorId || ''}`;
        case 'roleChange': return `roleChange:${outcome.actorId || ''}`;
        case 'movement': return `movement:${outcome.actorId || ''}`;
        case 'newModule': return `newModule:${(outcome.module?.moduleName || '').trim().toLowerCase()}`;
        case 'newOutfit': return `newOutfit:${outcome.outfit?.actorId || outcome.actorId || ''}:${(outcome.outfit?.outfitName || '').trim().toLowerCase()}`;
        case 'newActor': return `newActor:${(outcome.actor?.name || '').trim().toLowerCase()}`;
        default: return `${outcome.type}:${JSON.stringify(outcome)}`;
    }
}

/**
 * Merge revised tags into an entry. Tags are additive, except that a revised tag eclipses an existing tag
 * targeting the same actor (expressions, appearances, movements) or the same outcome key.
 */
function mergeRevisedTags<T extends RawTagSet>(original: T, revision: RawTagSet | undefined): T {
    if (!revision) return original;
    const outcomes = [...original.outcomes];
    for (const outcome of revision.outcomes) {
        const key = outcomeKey(outcome);
        const existingIndex = outcomes.findIndex(existing => outcomeKey(existing) === key);
        if (existingIndex >= 0) {
            outcomes[existingIndex] = outcome;
        } else {
            outcomes.push(outcome);
        }
    }
    return {
        ...original,
        expressions: mergeByActor(original.expressions, revision.expressions),
        appearances: mergeByActor(original.appearances, revision.appearances),
        movements: mergeByActor(original.movements, revision.movements),
        outcomes
    };
}

/** Drop entries with no content, carrying their tags into the following entry (or the preceding one, for a trailing empty entry). */
function dropEmptyRawEntries(rawEntries: RawEntry[]): RawEntry[] {
    const result: RawEntry[] = [];
    let carried: RawTagSet | null = null;
    for (const raw of rawEntries) {
        const combined: RawEntry = carried ? mergeRevisedTags({ ...raw, ...carried }, tagSetOf(raw)) : raw;
        if (!combined.message.trim()) {
            carried = tagSetOf(combined);
            continue;
        }
        result.push(combined);
        carried = null;
    }
    if (carried && result.length > 0) {
        result[result.length - 1] = mergeRevisedTags(result[result.length - 1], carried);
    }
    return result;
}

function resolveEmotion(moodRaw: string): Emotion | undefined {
    const emotionName = moodRaw.trim().toLowerCase();
    if (emotionName in Emotion) {
        return emotionName as Emotion;
    }
    const closestEmotion = findBestNameMatch(emotionName, Object.keys(EMOTION_MAPPING).map(e => ({ name: e })));
    if (closestEmotion) {
        console.log(`Emotion "${emotionName}" mapped to emotion "${EMOTION_MAPPING[closestEmotion.name]}".`);
        return EMOTION_MAPPING[closestEmotion.name];
    }
    console.warn(`Unrecognized emotion "${emotionName}" and no close match found; skipping.`);
    return undefined;
}

/**
 * Resolve raw (name-based) entries into ScriptEntries, walking the scene state sequentially so that
 * no-op changes (e.g. an actor already at the destination or already wearing the outfit) are dropped.
 */
function resolveRawEntries(rawEntries: RawEntry[], skit: SkitData, stage: Stage): ScriptEntry[] {
    const allActors: Actor[] = Object.values(stage.getSave().actors);
    let sceneModuleId = getCurrentSceneModuleId(skit, -1);
    const locations = getCurrentActorLocations(skit, -1);
    const outfits = getCurrentActorOutfits(skit, stage, -1);
    const emotions = getCurrentActorEmotions(skit, -1);

    return rawEntries.map(raw => {
        const entry: ScriptEntry = { speaker: raw.speaker, message: raw.message, speechUrl: '' };
        if (raw.speakerId) {
            entry.speakerId = raw.speakerId;
        }
        const movements: {[actorId: string]: string} = {};
        const outfitChanges: {[actorId: string]: string} = {};
        const actorEmotions: {[actorName: string]: Emotion} = {};

        for (const movement of raw.movements) {
            if (/^scene$/i.test(movement.actor.trim())) {
                const destinationId = resolveModuleByName(movement.destination, stage);
                if (!destinationId) {
                    console.warn(`Could not find module matching scene move destination: ${movement.destination}`);
                    continue;
                }
                if (destinationId !== sceneModuleId) {
                    // Move every actor currently present in the active scene module.
                    Object.entries(locations).forEach(([actorId, locationId]) => {
                        if (locationId === sceneModuleId) {
                            movements[actorId] = destinationId;
                            locations[actorId] = destinationId;
                        }
                    });
                    sceneModuleId = destinationId;
                    entry.moveToModuleId = destinationId;
                    console.log(`Scene movement detected: scene moves to ${movement.destination} (${destinationId})`);
                }
                continue;
            }

            const matchedActor = findBestNameMatch(movement.actor, allActors);
            if (!matchedActor) {
                console.warn(`Could not find actor matching movement: ${movement.actor}`);
                continue;
            }
            const destinationId = resolveMovementDestination(matchedActor, movement.destination, stage, skit, sceneModuleId);
            if (destinationId && destinationId !== locations[matchedActor.id]) {
                movements[matchedActor.id] = destinationId;
                locations[matchedActor.id] = destinationId;
            }
        }

        for (const appearance of raw.appearances) {
            const matchedActor = findBestNameMatch(appearance.actor, allActors);
            if (!matchedActor) {
                console.warn(`Could not find actor matching appearance: ${appearance.actor}`);
                continue;
            }
            const matchedOutfit = findBestNameMatch(appearance.outfit, matchedActor.outfits.map(outfit => ({ name: outfit.name, outfit })));
            if (!matchedOutfit) {
                console.warn(`Could not find outfit matching "${appearance.outfit}" for ${matchedActor.name}; discarding.`);
                continue;
            }
            if (matchedOutfit.outfit.id !== outfits[matchedActor.id]) {
                outfitChanges[matchedActor.id] = matchedOutfit.outfit.id;
                outfits[matchedActor.id] = matchedOutfit.outfit.id;
            }
        }

        for (const expression of raw.expressions) {
            const matchedActor = findBestNameMatch(expression.actor, allActors);
            if (!matchedActor) continue;
            const emotion = resolveEmotion(expression.mood);
            if (!emotion || emotion === emotions[matchedActor.name]) continue;
            actorEmotions[matchedActor.name] = emotion;
            emotions[matchedActor.name] = emotion;
        }

        if (Object.keys(actorEmotions).length > 0) entry.actorEmotions = actorEmotions;
        if (Object.keys(movements).length > 0) entry.movements = movements;
        if (Object.keys(outfitChanges).length > 0) entry.outfitChanges = outfitChanges;
        if (raw.outcomes.length > 0) entry.outcomes = [...raw.outcomes];
        return entry;
    });
}

/**
 * Ask the LLM to review freshly generated entries for narration voice and cue or outcome elements that were
 * missed or misattributed. Returns per-entry revisions (by position), or undefined where no revision was given.
 */
async function generateTagRevisions(skit: SkitData, newEntries: ScriptEntry[], stage: Stage): Promise<(RawEntryRevision | undefined)[]> {
    const revisions: (RawEntryRevision | undefined)[] = new Array(newEntries.length).fill(undefined);
    if (newEntries.length === 0) return revisions;

    // Analyze with the new entries applied, so present/absent characters reflect the scene's latest state.
    const analysisSkit: SkitData = { ...skit, script: [...skit.script, ...newEntries] };
    const playerName = stage.getSave().player.name;

    let retries = 2;
    while (retries > 0) {
        try {
            const revisionPrompt = buildSkitPrompt(analysisSkit, stage, 0,
                buildPromptSegment('Scene Script So Far', buildScriptLog(skit, [], stage)) +
                buildPromptSegment('New Entries Under Review', formatScriptEntriesXml(newEntries, stage, true)) +
                buildPromptSegment('Scene Cue Elements', buildCueElementRules()) +
                buildPromptSegment('Outcome Elements', buildOutcomeTagRules('Some Character')) +
                buildPromptSegment('Instruction',
                    `Review each of the New Entries Under Review against the Scene Cue Elements and Outcome Elements rules, and for narration voice. ` +
                    `The user character is ${playerName}; use each entry's Speaker to determine whose perspective it represents. ` +
                    `If ${playerName} is speaking and the narration is not first-person, rewrite the Content to use first-person narration (I, me, my) for the user character. ` +
                    `If the Speaker is anyone else (any other character or Narrator) and the narration is first-person, rewrite the Content to use second-person narration (you, your) for the user character. ` +
                    `Do not change the voice when it already follows these rules, and do not change third-person narration for other characters. ` +
                    `Leave all dialogue untouched, exactly as written, including quotation marks and any text style tags, even when dialogue uses a different person from the narration. ` +
                    `Only rewrite narration for these voice corrections; preserve the meaning, events, and all other details. ` +
                    `The Speaker is final; do not include it in your response. Supply cue and outcome elements that are missing, incomplete, or incorrect for each entry: ` +
                    `expressions that visibly shift, appearance changes, character or scene movements (including arrivals of Absent Characters and departures for factions or other modules), ` +
                    `and outcomes directly or clearly implied by that entry's content. ` +
                    `Elements already present on an entry do not need to be repeated unless they should be corrected; a revised element for the same character or stat replaces the original. ` +
                    `Output an <Entries> root containing one <Entry> per entry needing additions or corrections, each with an <Index> element matching the entry under review followed by its elements. ` +
                    `If voice correction is needed, include a <Content> element with the complete revised entry content, including unchanged dialogue; otherwise omit Content. ` +
                    `An entry may include Content, cue or outcome elements, or both. Entries that need no changes may be omitted. If nothing needs to change, output an empty <Entries></Entries>.`) +
                buildPromptSegment('Example Response',
                    `<Entries>\n` +
                    `  <Entry>\n` +
                    `    <Index>2</Index>\n` +
                    `    <Reasoning>Brief reasoning about why these elements are needed or corrected.</Reasoning>\n` +
                    `    <Content>I turn toward Some Character. "You should stay here," I say.</Content>\n` +
                    `    <Expression><Actor>Some Character</Actor><Mood>wonder</Mood></Expression>\n` +
                    `    <Movement><Actor>Another Character</Actor><Destination>Here</Destination></Movement>\n` +
                    `  </Entry>\n` +
                    `  <Entry>\n` +
                    `    <Index>4</Index>\n` +
                    `    <Reasoning>Brief reasoning about why these elements are needed or corrected.</Reasoning>\n` +
                    `    <StationStatChange><Stat>Morale</Stat><Amount>+1</Amount></StationStatChange>\n` +
                    `  </Entry>\n` +
                    `</Entries>`)
            );

            const response = await stage.makeText({
                prompt: revisionPrompt,
                min_tokens: 1,
                max_tokens: 2000,
                include_history: true,
                stop: ['</Entries>']
            });

            if (!response) {
                retries--;
                console.log('No tag revisions returned for new entries.');
                continue;
            }

            parseEntryRevisions(response, stage, analysisSkit).forEach((revised, position) => {
                const index = (revised.index !== undefined ? revised.index : position + 1) - 1;
                if (index < 0 || index >= newEntries.length) return;
                const current = revisions[index];
                revisions[index] = current ? {
                    ...mergeRevisedTags(current, revised),
                    message: revised.message ?? current.message
                } : revised;
            });
            console.log('Parsed tag revisions:', revisions);
            return revisions;
        } catch (error) {
            console.error('Error generating tag revisions:', error);
            retries--;
        }
    }

    return revisions;
}

async function generateSkitOutcomes(skit: SkitData, newEntries: ScriptEntry[], stage: Stage): Promise<Outcome[]> {
    if (newEntries.length === 0) return [];

    const analysisSkit: SkitData = { ...skit, script: [...skit.script, ...newEntries] };
    const outcomePrompt = buildSkitPrompt(analysisSkit, stage, 0,
        buildPromptSegment('Scene Script So Far', buildScriptLog(analysisSkit, [], stage)) +
        buildPromptSegment('Outcome Elements', buildOutcomeTagRules('Some Character')) +
        buildPromptSegment('Skit-Level Movement Outcomes',
            `Use <Movement><Actor>characterName</Actor><Destination>locationName or factionName</Destination></Movement> when a character is likely to leave the PARC for a faction or return to the station as a result of the scene. ` +
            `For a return to the station, use an existing module name or "PARC" if no particular module is indicated. ` +
            `A faction destination represents a departure or assignment away from the station; use FactionChange as well only if the character is also joining or leaving that faction permanently. ` +
            `Do not use Movement for the Scene itself or for routine movement between modules on the station; those belong in script entry cues.`) +
        buildPromptSegment('Instruction',
            `Analyze the entire Scene Script So Far, especially its latest action, and generate outcome tags for the skit as a whole if it ends at its current final entry. ` +
            `Identify important consequences that the current action is likely to lead to, including clearly implied outcomes that are not explicitly stated but would naturally follow from the scene. ` +
            `Focus on major developments: characters leaving or joining the station, permanent faction changes, significant role changes, new modules, new outfits, or new characters. ` +
            `Other outcomes may be included when they represent a significant result of the whole skit, not merely an isolated beat. ` +
            `Do not repeat outcomes already recorded on script entries or movements already shown by their cues, and do not invent unrelated events or speculative possibilities. ` +
            `Do not include Content, Speaker, or cue elements; return only outcome elements in one <Outcomes> root. ` +
            `If the skit ends here without any additional important or implied outcomes, return an empty <Outcomes></Outcomes>.`) +
        buildPromptSegment('Example Response',
            `<Outcomes><Movement><Actor>Some Character</Actor><Destination>Some Faction</Destination></Movement>` +
            `<NewAppearance><Actor>Another Character</Actor><Name>Mission Armor</Name><Description>Reinforced tactical plating over a dark undersuit.</Description></NewAppearance></Outcomes>`));

    for (let retries = 2; retries > 0; retries--) {
        try {
            const response = await stage.makeText({
                prompt: outcomePrompt,
                min_tokens: 1,
                max_tokens: 1000,
                include_history: true,
                stop: ['</Outcomes>']
            });
            if (response) {
                const root = /<Outcomes(?:\s[^>]*)?>([\s\S]*?)(?:<\/Outcomes\s*>|$)/i.exec(response);
                const entryRoot = /<Entries(?:\s[^>]*)?>([\s\S]*?)(?:<\/Entries\s*>|$)/i.exec(response);
                if (root || entryRoot || /<(?:StatChange|StationStatChange|FactionReputation|FactionChange|RoleChange|NewModule|NewAppearance|NewCharacter|Movement)(?:\s|>)/i.test(response)) {
                    const outcomes = parseSkitOutcomes(root?.[1] ?? entryRoot?.[1] ?? response, stage, analysisSkit);
                    console.log('Parsed skit outcomes:', outcomes);
                    return outcomes;
                }
            }
            console.warn('No skit outcomes returned.');
        } catch (error) {
            console.error('Error generating skit outcomes:', error);
        }
    }

    return [];
}

async function generateEntrySpeech(entry: ScriptEntry, stage: Stage): Promise<void> {
    const actor = findBestNameMatch(entry.speaker, Object.values(stage.getSave().actors));
    // Only TTS if the speaker matches an actor and the message includes dialogue in quotes.
    if (!actor || !entry.message.includes('"') || stage.getSave().disableTextToSpeech) {
        entry.speechUrl = '';
        return;
    }
    let transcript = entry.message.split('"').filter((_, i) => i % 2 === 1).join('.........').trim();
    // Strip asterisks or other markdown-like emphasis characters
    transcript = transcript.replace(/[\*_~`]+/g, '');
    // Strip tagged content like [shout], [whisper], etc.
    transcript = transcript.replace(/\[[^\]]*\]/g, '').trim();
    try {
        const ttsResponse = await stage.generator.speak({
            transcript: transcript,
            voice_id: actor.voiceId ?? undefined
        });
        entry.speechUrl = ttsResponse?.url || '';
    } catch (err) {
        console.error('Error generating TTS:', err);
        entry.speechUrl = '';
    }
}

export async function generateSkitSummary(skit: SkitData, stage: Stage): Promise<string> {
    let retries = 3;
    while (retries > 0) {
        const summaryPrompt = buildSkitPrompt(skit, stage, 0,
                buildPromptSegment('Scene Script for Analysis', buildScriptLog(skit, skit.script, stage)) +
                buildPromptSegment('Instruction', `The System will analyze the preceding scene script output a "[SUMMARY: <textSummary>]" tag with a brief summary of the entire scene's key events or outcomes.`)) +
            buildPromptSegment('Example Response',
                `[SUMMARY: A faction representative visits the PARC to make an offer to a patient, which they accept, leading to the patient's departure from the station to join that faction permanently.]`);
        let endResponse = await stage.makeText({
            prompt: summaryPrompt,
            min_tokens: 1,
            max_tokens: 300,
            include_history: true,
            stop: ['#END']
        });
        if (endResponse) {
            const summaryMatch = /\[SUMMARY:\s*([^\]]+)\]/i.exec(endResponse);
            if (summaryMatch && summaryMatch[1].trim().length > 30) {
                skit.summary = summaryMatch[1].trim();
                console.log('New summary for skit:', skit.summary);
                return skit.summary;
            }
        }
        retries--;
    }
    return '';
}

function buildDemonstrativeScript(stage: Stage): string {
    const save = stage.getSave();
    const entry = (content: string, speaker: string, ...elements: string[]): string =>
        `  <Entry>\n` +
        `    <Content>${content}</Content>\n` +
        `    <Speaker>${speaker}</Speaker>\n` +
        elements.map(element => `    ${element}\n`).join('') +
        `  </Entry>\n`;

    return `<Entries>\n` +
        entry(`Some Character does some actions in prose; for example, they may be waving to you, the player. They say, "My dialogue is in quotation marks."`, 'Some Character') +
        entry(`They add, "A character can have two consecutive entries, if they have more to say or do, and it makes sense to break up a lot of activity."`, 'Some Character',
            `<Expression><Actor>Some Character</Actor><Mood>pride</Mood></Expression>`) +
        entry(`Another Character strides in, grinning. "Changing speakers requires a new entry. Some Character changed their expression in this entry to react to my presence, but only I can speak here."`, 'Another Character',
            `<Movement><Actor>Another Character</Actor><Destination>Here</Destination></Movement>`,
            `<Expression><Actor>Another Character</Actor><Mood>joy</Mood></Expression>`,
            `<Expression><Actor>Some Character</Actor><Mood>wonder</Mood></Expression>`) +
        entry(`They nod in agreement, "If there's any dialogue at all, the entry must be attributed to the character speaking."`, 'Some Character') +
        entry(`Descriptive content or other scene events occurring around you, the player, can be attributed to the Narrator. Dialogue cannot be included in Narrator entries.`, 'Narrator',
            `<Expression><Actor>Some Character</Actor><Mood>approval</Mood></Expression>`) +
        (save.disableImpersonation ? '' :
            entry(`"Hey, Some Character," I greet them warmly. I'm the player, and my entries use first-person narrative voice, while all other skit entries use second-person to refer to me.`, save.player.name)) +
        entry(`Some Character ducks out with a smile. You hear their boots fade away down the corridor beyond.`, 'Narrator',
            `<Movement><Actor>Some Character</Actor><Destination>Other Module Name</Destination></Movement>`) +
        entry(`You and Another Character follow Some Character to the other module, where they have changed into more formal attire. "[shout]We'll miss you, Some Character![]" cries Another Character, utilizing a text style tag.`, 'Another Character',
            `<Movement><Actor>Scene</Actor><Destination>Other Module Name</Destination></Movement>`,
            `<Appearance><Actor>Some Character</Actor><Outfit>Formal Wear</Outfit></Appearance>`) +
        entry(`Some Character waves good-bye as they step beyond the bulkhead, leaving the PARC to join Faction Name. You watch on-screen as their shuttle detaches from the station and disappears into the stars. ` +
            `Your dataslate pings as Faction Name's payment hits your account.`, 'Some Character',
            `<Movement><Actor>Some Character</Actor><Destination>Faction Name</Destination></Movement>`,
            `<StationStatChange><Stat>Wealth</Stat><Amount>+1</Amount></StationStatChange>`) +
        `</Entries>`;
}

export async function generateSkitScript(skit: SkitData, stage: Stage): Promise<ScriptEntry[]> {

    const generalAlternativePrompts = [
        'Write compelling, fresh content that emphasizes dialogue and character interactions with suitable wit and flavor without recycling past material.',
        'Craft engaging and dynamic beats that highlight character dynamics and emotions while dodging redundant content.',
        'Eschew reliance on past themes by creating vivid and distinct moments that showcase character personalities through their actions and dialogue.',
        'Take care to avoid repetition of past events, instead focusing on advancing the scene with new developments and novel interactions.'
    ];
    const alternativePrompt = generalAlternativePrompts[Math.floor(Math.random() * generalAlternativePrompts.length)];
    const save = stage.getSave();
    const playerName = save.player.name;

    // Retry logic if response is null or no entries could be parsed
    let retries = 3;
    while (retries > 0) {
        try {
            const fullPrompt = buildSkitPrompt(skit, stage, 5 + retries * 5, // Start with lots of history, reducing each iteration.
                buildPromptSegment(`Demonstrative Script Formatting`, buildDemonstrativeScript(stage)) +
                buildPromptSegment(`Ongoing Scene Log`, buildScriptLog(skit, [], stage)) +
                buildPromptSegment(`Primary Instruction`, 
                `${skit.script.length == 0 ? 'Produce the initial moments of a scene (perhaps joined in medias res)' : 'Extend or conclude the current scene script'} with three to five entries, ` +
                `based upon the Premise and the specified Scene Prompt. Primarily involve the Present Characters, although Absent Characters may be moved to this location using Movement elements, if warranted. ` +
                `The script should tacitly consider characters' stats, relationships, past events, and the station's stats—among other factors—to craft a compelling scene. ` +
                `\n\nFollow the strict XML structure of the Demonstrative Script Formatting above: ` +
                `each entry's Content depicts actions in prose and character dialogue in quotation marks. Characters present their own actions and dialogue, while other events within the scene are attributed to the Narrator. ` +
                `Although a structured script format is employed, the actual Content should be professionally edited narrative prose. ` +
                (save.disableImpersonation ? 
                    `New entries refer to the player, ${playerName}, in second-person; all other characters are referred to in third-person, even in their own entries.` :
                    `Entries from the player, ${playerName}, are written in first-person, while other entries consistently refer to ${playerName} in second-person; all other characters are referred to in third-person, even in their own entries.`)) +
                buildPromptSegment(`Scene Cue Elements`, buildCueElementRules()) +
                buildPromptSegment(`Outcome Elements`, 
                            `In addition to the cue elements above, you may include outcome elements within an entry to indicate important or relevant rewards or penalties, reflecting the narrative content; ` +
                            `typically, these are included in the entry that triggers them. Weigh other outcome elements in the scene's script to avoid redundancy or overkill. ` +
                            `For each entry, consider and output particularly suitable elements, avoiding redundant or unnecessary ones. ` + buildOutcomeTagRules('Some Character')
                ) +
                buildPromptSegment(`Current Instruction`, 
                `The System will now craft and output multiple narrative entries, developing this scene for a visual novel, as a single <Entries> element containing <Entry> elements per the Demonstrative Script Formatting and historic formatting, obeying the rules above. ` +
                `This is a skit in a video game, so avoid major developments or concrete details which would fundamentally alter or subvert the mechanics of the game. ` +
                (skit.script.length == 0 ? 'As this is the initial, establishing moment of a new scene, evaluate the current appearance and alternative appearances of each character and use Appearance elements to update the characters to the most appropriate outfit for the moment. ' : '') +
                `Generally, focus upon interpersonal dynamics, character growth, faction and patient relationships, and the Station's state, capabilities, and inhabitants. ` +
                `Ensure that the nature and writing of the scene suit the current Narrative Tone suggested above. ` +
                `\n\n${alternativePrompt}` +
                ((save.language || 'English').toLowerCase() !== 'english' ? `\n\nNote: The game is now being played in ${save.language}. Regardless of historic language use, generate this skit's Content in ${save.language} accordingly. Element names and the values of expression, appearance, movement, and outcome elements continue to use English (these are invisible to the user).` : '') +
                ``)
            );

            const response = await stage.makeText({
                template: fullPrompt,
                min_tokens: 10,
                max_tokens: 1200,
                include_history: true,
                stop: ['</Entries>']
            });

            if (!response || response.trim().length === 0) {
                retries--;
                continue;
            }

            let rawEntries = parseEntriesXml(response, stage, skit);
            if (rawEntries.length === 0) {
                console.warn('No complete <Entry> elements found in response; unable to parse script entries. Response was:', response);
                retries--;
                continue;
            }

            rawEntries = dropEmptyRawEntries(rawEntries);

            // Adjust speaker names to match actor (or player) names where possible.
            const speakerCandidates = [...Object.values(save.actors), { name: playerName, id: 'player' }];
            for (const raw of rawEntries) {
                if (raw.speaker === 'NARRATOR') continue;
                const matched = findBestNameMatch(raw.speaker, speakerCandidates);
                if (matched) {
                    raw.speakerId = matched.id;
                    raw.speaker = matched.name;
                }
            }

            if (save.disableImpersonation) {
                // If impersonation is undesired, find any entry where the speaker matches the player and drop all messages from that point.
                const playerEntryIndex = rawEntries.findIndex(raw => raw.speakerId === 'player' || raw.speaker.toLowerCase() === playerName.toLowerCase());
                if (playerEntryIndex !== -1) {
                    console.log(`Player entry found at index ${playerEntryIndex}. Removing all subsequent entries to disable impersonation.`);
                    rawEntries.splice(playerEntryIndex);
                }
            }

            rawEntries = splitRawEntriesByLineBreaks(rawEntries);
            if (rawEntries.length === 0) {
                console.warn('All parsed entries were discarded; retrying.');
                retries--;
                continue;
            }

            const initialEntries = resolveRawEntries(rawEntries, skit, stage);

            // TTS and outcome analysis use the original content while the revision pass can return replacement content.
            const [, revisions, outcomes] = await Promise.all([
                Promise.all(initialEntries.map(entry => generateEntrySpeech(entry, stage))),
                generateTagRevisions(skit, initialEntries, stage),
                generateSkitOutcomes(skit, initialEntries, stage)
            ]);

            const finalEntries = resolveRawEntries(rawEntries.map((raw, index) => {
                const revision = revisions[index];
                return revision ? {
                    ...mergeRevisedTags(raw, revision),
                    message: revision.message ?? raw.message
                } : raw;
            }), skit, stage);
            finalEntries.forEach((entry, index) => {
                entry.speechUrl = initialEntries[index]?.speechUrl || '';
            });

            skit.outcomes = outcomes;
            stage.pushMessage(revisions.some(revision => revision?.message !== undefined) ?
                formatScriptEntriesXml(finalEntries, stage) :
                (/<\/Entries>/i.test(response) ? response.trim() : `${response.trim()}\n</Entries>`));

            return finalEntries;
        } catch (error) {
            console.error('Error generating skit script:', error);
        }
        retries--;
    }

    stage.saveGame();
    skit.outcomes = [];
    return [];
}

export function accumulateOutcomes(scriptEntries: ScriptEntry[], stage: Stage): Outcome[] {
    const statTotals = new Map<string, { outcome: Outcome; total: number; order: number }>();
    const factionReputationTotals = new Map<string, { outcome: Outcome; total: number; order: number }>();
    const newRole = new Map<string, Outcome>();
    const factionHistories = new Map<string, { entries: { value: string; outcome: Outcome; order: number }[] }>();
    const movementOutcomesByActor = new Map<string, { outcome: Outcome; order: number }>();
    const acceptedActors: { outcome: Outcome; order: number}[] = [];
    const acceptedActorNames: { name: string; index: number }[] = [];
    const acceptedModules: { outcome: Outcome; order: number }[] = [];
    const acceptedModuleNames: { name: string; index: number }[] = [];
    const acceptedOutfitsByActor = new Map<string, { outcome: Outcome; order: number }[]>();
    
    let orderCounter = 0;

    const nextOrder = (): number => orderCounter++;

    const appendNettingHistory = (
        history: { value: string; outcome: Outcome; order: number }[],
        value: string,
        outcome: Outcome,
        initialValue: string
    ): { value: string; outcome: Outcome; order: number }[] => {
        const existingIndex = history.findIndex(entry => entry.value === value);

        if (value === initialValue) {
            return [];
        }

        if (existingIndex !== -1) return history.slice(0, existingIndex + 1);

        return [...history, { value, outcome, order: nextOrder() }];
    };

    for (const entry of scriptEntries) {
        for (const outcome of entry.outcomes || []) {
            switch (outcome.type) {
                case 'actorStat':
                case 'stationStat': {
                    const statKey = `${outcome.type}:${outcome.type === 'actorStat' ? outcome.actorId || '' : ''}:${String(outcome.stat || '')}`;
                    const current = statTotals.get(statKey) || { outcome: { ...outcome }, total: 0, order: nextOrder() };
                    current.total += outcome.amount || 0;
                    current.outcome = { ...current.outcome, amount: current.total };
                    statTotals.set(statKey, current);
                    break;
                }
                case 'factionReputation': {
                    const factionKey = outcome.factionId || '';
                    const current = factionReputationTotals.get(factionKey) || { outcome: { ...outcome }, total: 0, order: nextOrder() };
                    current.total += outcome.amount || 0;
                    current.outcome = { ...current.outcome, amount: current.total };
                    factionReputationTotals.set(factionKey, current);
                    break;
                }
                case 'roleChange': {
                    const actorKey = outcome.actorId || '';
                    if (!actorKey) {
                        break;
                    }

                    newRole.set(actorKey, { ...outcome });
                    break;
                }
                case 'factionChange': {
                    const actorKey = outcome.actorId || '';
                    const currentHistory = factionHistories.get(actorKey)?.entries || [];
                    const initialFaction = stage.getSave().actors[actorKey]?.factionId || '';
                    const updatedHistory = appendNettingHistory(currentHistory, outcome.factionId || '', outcome, initialFaction);
                    if (updatedHistory.length === 0) {
                        factionHistories.delete(actorKey);
                    } else {
                        factionHistories.set(actorKey, { entries: updatedHistory });
                    }
                    break;
                }
                case 'movement': {
                    const actorKey = outcome.actorId || '';
                    if (!actorKey) {
                        break;
                    }

                    if (!outcome.factionId && !outcome.moduleId) {
                        break;
                    }

                    movementOutcomesByActor.set(actorKey, {
                        outcome: { ...outcome },
                        order: nextOrder()
                    });
                    break;
                }
                case 'newModule': {
                    const moduleName = outcome.module?.moduleName?.trim() || '';
                    if (!moduleName) {
                        break;
                    }

                    const similarExistingModule = findBestNameMatch(moduleName, acceptedModuleNames.map(existing => ({ name: existing.name })));
                    if (similarExistingModule) {
                        break;
                    }

                    acceptedModuleNames.push({ name: moduleName, index: acceptedModules.length });
                    acceptedModules.push({ outcome: { ...outcome, module: outcome.module ? { ...outcome.module } : outcome.module }, order: nextOrder() });
                    break;
                }
                case 'newActor': {
                    const actorName = outcome.actor?.name?.trim() || '';
                    if (!actorName) {
                        break;
                    }

                    const similarExistingActor = findBestNameMatch(actorName, acceptedActorNames.map(existing => ({ name: existing.name })));
                    if (similarExistingActor) {
                        break;
                    }

                    acceptedActorNames.push({ name: actorName, index: acceptedActors.length });
                    acceptedActors.push({ outcome: { ...outcome, actor: outcome.actor ? { ...outcome.actor } : outcome.actor }, order: nextOrder() });
                    break;
                }
                case 'newOutfit': {
                    const actorId = outcome.outfit?.actorId || outcome.actorId || '';
                    const outfitName = outcome.outfit?.outfitName?.trim() || '';
                    if (!actorId || !outfitName) {
                        break;
                    }

                    const actorOutfits = acceptedOutfitsByActor.get(actorId) || [];
                    const similarExistingOutfit = findBestNameMatch(outfitName, actorOutfits.map(existing => ({ name: existing.outcome.outfit?.outfitName || '' })));
                    if (similarExistingOutfit) {
                        break;
                    }

                    actorOutfits.push({ outcome: { ...outcome, outfit: outcome.outfit ? { ...outcome.outfit } : outcome.outfit }, order: nextOrder() });
                    acceptedOutfitsByActor.set(actorId, actorOutfits);
                    break;
                }
            }
        }
    }

    const accumulated: { outcome: Outcome; order: number }[] = [];

    statTotals.forEach(({ outcome, total, order }) => {
        // If the effective result is no change, don't add it. Need to look at max/minimum value for the actual current target stat to make this determination.
        let effectiveTotal = total;
        if (outcome.actorId && outcome.stat && Object.values(Stat).includes(outcome.stat as Stat)) {
            const currentValue = stage.getSave().actors[outcome.actorId].stats[outcome.stat as Stat];
            effectiveTotal = Math.max(1, Math.min(10, currentValue + total)) - currentValue;
        } else if (outcome.stat && Object.values(StationStat).includes(outcome.stat as StationStat)) {
            const currentValue = stage.getSave().stationStats?.[outcome.stat as StationStat] ?? 1;
            effectiveTotal = Math.max(1, Math.min(10, currentValue + total)) - currentValue;
        }

        if (effectiveTotal !== 0) {
            accumulated.push({ outcome: { ...outcome, amount: effectiveTotal }, order });
        }
    });

    factionReputationTotals.forEach(({ outcome, total, order }) => {
        
        // Similar to stat totals, if the effective result is no change, don't add it. Look at current reputation with the faction to determine this.
        let effectiveTotal = total;
        if (outcome.factionId) {
            const currentReputation = stage.getSave().factions[outcome.factionId]?.reputation ?? 1;
            effectiveTotal = Math.max(1, Math.min(10, currentReputation + total)) - currentReputation;
        }

        if (effectiveTotal !== 0) {
            accumulated.push({ outcome: { ...outcome, amount: effectiveTotal }, order });
        }
    });

    newRole.forEach((outcome, actorId) => {
        if (outcome.role !== getRole(stage.getSave().actors[actorId], stage.getSave())) {
            accumulated.push({ outcome: { ...outcome }, order: 0 });
        }
    });

    factionHistories.forEach(({ entries }) => {
        entries.forEach(entry => accumulated.push({ outcome: { ...entry.outcome, factionId: entry.value }, order: entry.order }));
    });

    movementOutcomesByActor.forEach(({ outcome, order }) => {
        const actor = stage.getSave().actors[outcome.actorId || ''];
        if (actor && Object.keys(stage.getSave().factions).includes(actor.locationId) != !!outcome.factionId) {
            accumulated.push({ outcome: { ...outcome }, order });
        }
    });

    acceptedModules.forEach(entry => accumulated.push({ outcome: entry.outcome, order: entry.order }));
    acceptedOutfitsByActor.forEach(entries => {
        entries.forEach(entry => accumulated.push({ outcome: entry.outcome, order: entry.order }));
    });

    acceptedActors.forEach(entry => accumulated.push({ outcome: entry.outcome, order: entry.order }));

    return accumulated
        .sort((left, right) => left.order - right.order)
        .map(entry => entry.outcome);
}

export async function updateCharacterArc(stage: Stage, skit: SkitData, actor: Actor): Promise<void> {
    const analysisPrompt = buildSkitPrompt(skit, stage, 0,
        buildPromptSegment(`Scene Script for Analysis`, `${buildScriptLog(skit, [], stage)}`) +
        buildPromptSegment(`${actor.name}'s Current Character Arc`, `${actor.characterArc || 'No established character arc.'}`) +
        buildPromptSegment(`Instruction`, 
            `Analyze the preceding scene script and ${actor.name}'s character arc, then output a revised character arc paragraph that reflects any significant developments from the latest scene script. ` +
            `The character arc should be a concise summary of the character's growth, challenges, and changes experienced so far on the PARC. ` +
            `Focus on key emotional beats, relationships, and personal growth that have occurred up to this point. ` +
            `The System output should be a single paragraph, maintaining the same tone and style as the existing character arc.` +
            `If there are no significant developments, simply repeat the existing character arc without changes. `) +
        buildPromptSegment(`Full Examples`, 
            `Revised Character Arc: John Smith has yet to find their footing in the PARC; they can't seem to make friends with the other patients—beyond the StationAide—, and the director hasn't proven trustworthy.\n[END]\n\n` +
            `Revised Character Arc: Jane Doe has started to open up to others, forming tentative friendships. She feels a bit out of her depth in her role as Custodian, but appreciates the trust the director has placed in her and hopes to prove that faith justified.\n[END]\n`)
        );
    
    const requestAnalysis = await stage.makeText({
        prompt: analysisPrompt,
        min_tokens: 50,
        max_tokens: 400,
        include_history: true,
        stop: ['[END]']
    });
    if (requestAnalysis) {
        let analysisText = requestAnalysis.trim();
        // Some prefix ending with "Arc:" may be present; remove it.
        const arcPrefixMatch = analysisText.match(/^(.*Arc:)/i);
        if (arcPrefixMatch) {
            analysisText = analysisText.substring(arcPrefixMatch[1].length).trim();
        }
        analysisText = analysisText.replace(/^"|"$/g, '').trim();
        // Update actor's character arc
        actor.characterArc = analysisText || actor.characterArc;
        console.log(`Updated character arc for ${actor.name}: ${actor.characterArc}`);
    }
}


export default {
    SkitType: SkitType
};


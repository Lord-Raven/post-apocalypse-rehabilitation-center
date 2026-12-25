const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const esbuild = require('esbuild');

// The skit only needs AspectRatio from stages-ts; its package entry has broken Node ESM imports.
const bundle = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, '../src/Skit.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    alias: {
        '@chub-ai/stages-ts': path.resolve(__dirname, '../node_modules/@chub-ai/stages-ts/dist/types/generation/images.js')
    },
    external: ['react', 'react-dom', '@mui/*', '@lord-raven/*', 'uuid', '@emotion/*']
});
const skitModule = new Module(__filename);
skitModule.filename = __filename;
skitModule.paths = module.paths;
skitModule._compile(bundle.outputFiles[0].text, __filename);

const { accumulateOutcomes, generateSkitScript, SkitType } = skitModule.exports;

function createStage(responses) {
    const layout = {
        getModuleById: () => null,
        getModulesWhere: () => []
    };
    const save = {
        player: { name: 'Avery Vale', description: '' },
        aide: { name: 'StationAide', description: '' },
        actors: {},
        factions: {},
        layout,
        day: 1,
        turn: 0
    };
    const requests = [];
    const transcripts = [];
    const pushed = [];
    const stage = {
        TONE_MAP: { Original: 'Original' },
        getSave: () => save,
        getLayout: () => layout,
        saveGame: () => {},
        pushMessage: message => pushed.push(message),
        makeText: async request => {
            requests.push(request);
            return responses.shift();
        },
        generator: {
            speak: async request => {
                transcripts.push(request.transcript);
                return { url: 'speech-url' };
            }
        }
    };
    return { stage, save, requests, transcripts, pushed };
}

function createSkit() {
    return { type: SkitType.DIRECTOR_MODULE, moduleId: 'room', script: [], context: {} };
}

function entry(content, speaker, tags = '') {
    return `<Entry><Content>${content}</Content><Speaker>${speaker}</Speaker>${tags}</Entry>`;
}

function entries(...items) {
    return `<Entries>${items.join('')}</Entries>`;
}

function outcomes(...items) {
    return `<Outcomes>${items.join('')}</Outcomes>`;
}

test('asks for user-aware voice revisions without altering dialogue and leaves unchanged content alone', async () => {
    const original = 'You enter the room. "I am here," you say.';
    const revised = 'I enter the room. "I am here," I say.';
    const originalOther = 'I turn to Avery. "I will wait," I say.';
    const revisedOther = 'You turn to Avery. "I will wait," I say.';
    const { stage, requests } = createStage([
        entries(entry(original, 'Avery Vale'), entry(originalOther, 'Someone Else'), entry('You wait.', 'Narrator')),
        entries(
            '<Entry><Index>1</Index><Content>' + revised + '</Content></Entry>',
            '<Entry><Index>2</Index><Content>' + revisedOther + '</Content></Entry>'
        ),
        outcomes()
    ]);

    const result = await generateSkitScript(createSkit(), stage);

    assert.deepEqual(result.map(item => [item.speaker, item.message]), [
        ['Avery Vale', revised],
        ['Someone Else', revisedOther],
        ['NARRATOR', 'You wait.']
    ]);
    const prompt = requests[1].prompt;
    assert.match(prompt, /user character is Avery Vale/);
    assert.match(prompt, /Avery Vale is speaking and the narration is not first-person.*first-person narration/);
    assert.match(prompt, /any other character or Narrator.*narration is first-person.*second-person narration/);
    assert.match(prompt, /Leave all dialogue untouched, exactly as written/);
    assert.match(prompt, /do not change third-person narration for other characters/);
    assert.match(prompt, /If voice correction is needed, include a <Content> element with the complete revised entry content, including unchanged dialogue; otherwise omit Content/);
    assert.match(prompt, /Speaker is final; do not include it/);
});

test('merges tag-only and content revisions by index without enforcing dialogue or changing TTS input', async () => {
    const { stage, save, transcripts, pushed } = createStage([
        entries(
            entry('They glance at you. "I am here," they say.', 'Some Character',
                '<Expression><Actor>Some Character</Actor><Mood>neutral</Mood></Expression>'),
            entry('You listen.', 'Narrator'),
            entry('I nod.', 'Avery Vale')
        ),
        entries(
            '<Entry><Index>1</Index><Content>They glance at you. "I changed dialogue," they say.</Content><Expression><Actor>Some Character</Actor><Mood>joy</Mood></Expression></Entry>',
            '<Entry><Index>2</Index><StationStatChange><Stat>Wealth</Stat><Amount>+1</Amount></StationStatChange></Entry>',
            '<Entry><Index>3</Index><Content>I nod again.</Content></Entry>',
            '<Entry><Index>3</Index><StationStatChange><Stat>Security</Stat><Amount>+2</Amount></StationStatChange></Entry>',
            '<Entry><Index>99</Index><Content>Ignore this.</Content></Entry>'
        ),
        outcomes()
    ]);
    save.actors.character = {
        id: 'character', name: 'Some Character', locationId: 'elsewhere', outfitId: 'outfit',
        outfits: [], stats: {}, getOutfitById: () => ({ name: 'Outfit' }),
        getDescription: () => '', isOffSite: () => false
    };

    const result = await generateSkitScript(createSkit(), stage);

    assert.deepEqual(result.map(item => item.message), [
        'They glance at you. "I changed dialogue," they say.', 'You listen.', 'I nod again.'
    ]);
    assert.deepEqual(result[0].actorEmotions, { 'Some Character': 'joy' });
    assert.deepEqual(result[1].outcomes, [{ type: 'stationStat', stat: 'Wealth', amount: 1 }]);
    assert.deepEqual(result[2].outcomes, [{ type: 'stationStat', stat: 'Security', amount: 2 }]);
    assert.deepEqual(transcripts, ['I am here,']);
    assert.equal(result[0].speechUrl, 'speech-url');
    assert.match(pushed[0], /I changed dialogue/);
});

test('preserves the original content when no revision or only tags are supplied', async () => {
    for (const revision of [
        entries(),
        entries('<Entry><Index>1</Index><StationStatChange><Stat>Wealth</Stat><Amount>+1</Amount></StationStatChange></Entry>')
    ]) {
        const original = entries(entry('I wait.', 'Narrator'));
        const { stage, pushed } = createStage([original, revision, outcomes()]);
        const result = await generateSkitScript(createSkit(), stage);

        assert.equal(result[0].message, 'I wait.');
        assert.deepEqual(pushed, [original]);
        assert.deepEqual(result[0].outcomes, revision === '<Entries></Entries>' ? undefined : [
            { type: 'stationStat', stat: 'Wealth', amount: 1 }
        ]);
    }
});

test('generates skit-level outcomes alongside revision and TTS, using the whole script and replacing old outcomes', async () => {
    const { stage, save, requests, transcripts } = createStage([
        entries(entry('A new chapter begins. "I am ready," they say.', 'Some Character')),
        entries(),
        outcomes(
            '<NewModule><Name>Observatory</Name><Role>Astronomer</Role><Description>A place to study distant stars.</Description></NewModule>',
            '<NewAppearance><Actor>Some Character</Actor><Name>Mission Armor</Name><Description>Reinforced tactical plating.</Description></NewAppearance>',
            '<FactionChange><Actor>Some Character</Actor><Faction>Stellar Concord</Faction></FactionChange>',
            '<Movement><Actor>Some Character</Actor><Destination>Stellar Concord</Destination></Movement>'
        )
    ]);
    save.actors.character = {
        id: 'character', name: 'Some Character', locationId: 'room', outfitId: 'outfit',
        outfits: [], stats: {}, heldRoles: {}, getOutfitById: () => ({ name: 'Outfit' }),
        getDescription: () => '', isOffSite: () => false
    };
    save.factions.concord = { id: 'concord', name: 'Stellar Concord' };
    const skit = createSkit();
    skit.initialActorLocations = { character: 'room' };
    skit.script.push({ speaker: 'NARRATOR', message: 'Earlier, a faction made an offer.', speechUrl: '' });
    skit.outcomes = [{ type: 'stationStat', stat: 'Wealth', amount: 1 }];

    let releaseRevision;
    let releaseOutcomes;
    let releaseSpeech;
    const originalMakeText = stage.makeText;
    stage.makeText = request => {
        const response = originalMakeText(request);
        return new Promise(resolve => {
            if (requests.length === 1) resolve(response);
            else if (requests.length === 2) releaseRevision = () => resolve(response);
            else releaseOutcomes = () => resolve(response);
        });
    };
    const originalSpeak = stage.generator.speak;
    stage.generator.speak = request => new Promise(resolve => {
        releaseSpeech = () => resolve(originalSpeak(request));
    });
    const generation = generateSkitScript(skit, stage);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 3);
    assert.equal(typeof releaseSpeech, 'function');
    releaseSpeech();
    releaseRevision();
    releaseOutcomes();
    const result = await generation;

    assert.equal(requests.length, 3);
    assert.deepEqual(transcripts, ['I am ready,']);
    assert.equal(result[0].outcomes, undefined);
    assert.deepEqual(skit.outcomes.map(outcome => outcome.type).sort(), ['factionChange', 'movement', 'newModule', 'newOutfit']);
    assert.equal(skit.outcomes.find(outcome => outcome.type === 'newModule').module.moduleName, 'Observatory');
    assert.equal(skit.outcomes.find(outcome => outcome.type === 'newOutfit').outfit.actorId, 'character');
    assert.deepEqual(skit.outcomes.find(outcome => outcome.type === 'factionChange'), { type: 'factionChange', actorId: 'character', factionId: 'concord' });
    assert.deepEqual(skit.outcomes.find(outcome => outcome.type === 'movement'), { type: 'movement', actorId: 'character', factionId: 'concord' });
    const prompt = requests[2].prompt;
    assert.match(prompt, /Earlier, a faction made an offer/);
    assert.match(prompt, /A new chapter begins/);
    assert.match(prompt, /skit as a whole if it ends at its current final entry/);
    assert.match(prompt, /clearly implied outcomes/);
    assert.match(prompt, /characters leaving or joining the station/);
    assert.match(prompt, /Do not repeat outcomes already recorded on script entries/);
    assert.match(prompt, /empty <Outcomes><\/Outcomes>/);
    assert.deepEqual(accumulateOutcomes([
        ...skit.script, ...result,
        { speaker: 'NARRATOR', message: '', speechUrl: '', outcomes: skit.outcomes }
    ], stage).map(outcome => outcome.type).sort(), ['factionChange', 'movement', 'newModule', 'newOutfit']);
});

test('empty skit outcomes replace previous ones and do not discard entry outcomes', async () => {
    const { stage } = createStage([
        entries(entry('The crew celebrates.', 'Narrator', '<StationStatChange><Stat>Harmony</Stat><Amount>+1</Amount></StationStatChange>')),
        entries(),
        outcomes()
    ]);
    const skit = createSkit();
    skit.outcomes = [{ type: 'newModule', module: { id: 'old', moduleName: 'Old', roleName: 'Old Role', description: 'Old' } }];

    const result = await generateSkitScript(skit, stage);

    assert.deepEqual(skit.outcomes, []);
    assert.deepEqual(result[0].outcomes, [{ type: 'stationStat', stat: 'Harmony', amount: 1 }]);
});

test('parses skit movements without duplicating cue movements or creating scene movements', async () => {
    const { stage, save } = createStage([
        entries(entry('The crew prepares to leave.', 'Narrator',
            '<Movement><Actor>Some Character</Actor><Destination>Comms</Destination></Movement>')),
        entries(),
        outcomes(
            '<Movement><Actor>Scene</Actor><Destination>Stellar Concord</Destination></Movement>',
            '<Movement><Actor>Some Character</Actor><Destination>Comms</Destination></Movement>',
            '<Movement><Actor>Another Character</Actor><Destination>Stellar Concord</Destination></Movement>',
            '<Movement><Actor>Returning Character</Actor><Destination>PARC</Destination></Movement>',
            '<Movement><Actor>Unknown</Actor><Destination>Stellar Concord</Destination></Movement>'
        )
    ]);
    for (const [id, name, locationId] of [
        ['character', 'Some Character', 'room'],
        ['another', 'Another Character', 'room'],
        ['returning', 'Returning Character', 'concord']
    ]) {
        save.actors[id] = {
            id, name, locationId, outfitId: 'outfit', outfits: [], stats: {}, heldRoles: {},
            getOutfitById: () => ({ name: 'Outfit' }), getDescription: () => '', isOffSite: () => locationId === 'concord'
        };
    }
    save.factions.concord = { id: 'concord', name: 'Stellar Concord' };
    save.layout.getModulesWhere = () => [{ id: 'comms', type: 'comms', getAttribute: key => key === 'name' ? 'Comms' : '' }];
    const skit = createSkit();

    const result = await generateSkitScript(skit, stage);

    assert.deepEqual(result[0].movements, { character: 'comms' });
    assert.deepEqual(skit.outcomes, [
        { type: 'movement', actorId: 'another', factionId: 'concord' },
        { type: 'movement', actorId: 'returning', moduleId: 'comms' }
    ]);
});

test('clears stale outcomes after an unsuccessful outcome request', async () => {
    const { stage } = createStage([entries(entry('You wait.', 'Narrator')), entries(), '', '']);
    const skit = createSkit();
    skit.outcomes = [{ type: 'stationStat', stat: 'Wealth', amount: 1 }];

    const result = await generateSkitScript(skit, stage);

    assert.equal(result.length, 1);
    assert.deepEqual(skit.outcomes, []);
});

test('accumulates faction changes and still nets repeated or reversed changes', () => {
    const { stage } = createStage([]);
    const first = { type: 'factionChange', actorId: 'character', factionId: 'concord' };
    const second = { type: 'factionChange', actorId: 'character', factionId: 'other' };
    const entry = outcome => ({ speaker: 'NARRATOR', message: '', speechUrl: '', outcomes: [outcome] });

    assert.deepEqual(accumulateOutcomes([entry(first)], stage), [first]);
    assert.deepEqual(accumulateOutcomes([entry(first), entry(first)], stage), [first]);
    assert.deepEqual(accumulateOutcomes([entry(first), entry(second), entry(first)], stage), [first]);
    assert.deepEqual(accumulateOutcomes([entry(first), entry({ ...first, factionId: '' })], stage), []);
});

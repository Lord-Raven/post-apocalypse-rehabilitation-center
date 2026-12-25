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

const { generateSkitScript, SkitType } = skitModule.exports;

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
        )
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
        )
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
        const { stage, pushed } = createStage([original, revision]);
        const result = await generateSkitScript(createSkit(), stage);

        assert.equal(result[0].message, 'I wait.');
        assert.deepEqual(pushed, [original]);
        assert.deepEqual(result[0].outcomes, revision === '<Entries></Entries>' ? undefined : [
            { type: 'stationStat', stat: 'Wealth', amount: 1 }
        ]);
    }
});

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { data, searchNeoFindDatabase } = require('../database.js');

const titles = {
  pl: ['Układ Słoneczny', 'Fotosynteza', 'DNA', 'Wulkan', 'Ocean', 'Księżyc', 'Czarna dziura', 'Sztuczna inteligencja', 'Robotyka', 'Minecraft', 'Roblox', 'War Thunder', 'Delfin butlonosy', 'Pingwin cesarski', 'Pies', 'Kot', 'Pszczoła miodna', 'Delfin', 'Orka'],
  en: ['Solar System', 'Photosynthesis', 'DNA', 'Volcano', 'Ocean', 'Moon', 'Black hole', 'Artificial intelligence', 'Robotics', 'Minecraft', 'Roblox', 'War Thunder', 'Bottlenose dolphin', 'Emperor penguin', 'Dog', 'Cat', 'Honey bee', 'Dolphin', 'Orca'],
  es: ['Sistema solar', 'Fotosíntesis', 'ADN', 'Volcán', 'Océano', 'Luna', 'Agujero negro', 'Inteligencia artificial', 'Robótica', 'Minecraft', 'Roblox', 'War Thunder', 'Delfín mular', 'Pingüino emperador', 'Perro', 'Gato', 'Abeja melífera', 'Delfín', 'Orca'],
  fr: ['Système solaire', 'Photosynthèse', 'ADN', 'Volcan', 'Océan', 'Lune', 'Trou noir', 'Intelligence artificielle', 'Robotique', 'Minecraft', 'Roblox', 'War Thunder', 'Grand dauphin', 'Manchot empereur', 'Chien', 'Chat', 'Abeille domestique', 'Dauphin', 'Orque']
};

const descriptionTokens = {
  pl: ['układ słoneczny', 'fotosynteza', 'dna', 'wulkan', 'ocean', 'księżyc', 'czarna dziura', 'sztuczna inteligencja', 'robotyka', 'minecraft', 'roblox', 'war thunder', 'delfin butlonosy', 'pingwin cesarski', 'pies', 'kot', 'pszczoła miodna', 'delfiny', 'orka'],
  en: ['solar system', 'photosynthesis', 'dna', 'volcano', 'ocean', 'moon', 'black hole', 'artificial intelligence', 'robotics', 'minecraft', 'roblox', 'war thunder', 'bottlenose dolphin', 'emperor penguin', 'dog', 'cat', 'honey bee', 'dolphins', 'orca'],
  es: ['sistema solar', 'fotosíntesis', 'adn', 'volcán', 'océano', 'luna', 'agujero negro', 'inteligencia artificial', 'robótica', 'minecraft', 'roblox', 'war thunder', 'delfín mular', 'pingüino emperador', 'perro', 'gato', 'abeja melífera', 'delfines', 'orca'],
  fr: ['système solaire', 'photosynthèse', 'adn', 'volcan', 'océan', 'lune', 'trou noir', 'intelligence artificielle', 'robotique', 'minecraft', 'roblox', 'war thunder', 'grand dauphin', 'manchot empereur', 'chien', 'chat', 'abeille domestique', 'dauphins', 'orque']
};

const categories = {
  pl: ['Nauka', 'Gry', 'Zwierzęta'],
  en: ['Science', 'Games', 'Animals'],
  es: ['Ciencia', 'Juegos', 'Animales'],
  fr: ['Sciences', 'Jeux', 'Animaux']
};

const ids = Array.from({ length: 19 }, (_, index) => `N${String(index + 12).padStart(4, '0')}`);

describe('NeoFind database canonical topics', () => {
  it('keeps the same 79 IDs in every language and no duplicate titles', () => {
    const reference = data.pl.map(item => item.id).sort();
    assert.equal(reference.length, 79);
    for (const [language, list] of Object.entries(data)) {
      assert.deepEqual(list.map(item => item.id).sort(), reference, language);
      const normalizedTitles = list.map(item => item.title.toLocaleLowerCase(language));
      assert.equal(new Set(normalizedTitles).size, list.length, `${language}: duplicate title`);
    }
  });

  for (const language of Object.keys(titles)) {
    it(`matches title, category and description for N0012-N0030 in ${language}`, () => {
      const records = new Map(data[language].map(item => [item.id, item]));
      ids.forEach((id, index) => {
        const record = records.get(id);
        assert.ok(record, `${language}/${id}: missing record`);
        assert.equal(record.title, titles[language][index], `${language}/${id}: title`);
        const expectedCategory = index <= 8
          ? categories[language][0]
          : index <= 11 ? categories[language][1] : categories[language][2];
        assert.equal(record.category, expectedCategory, `${language}/${id}: category`);
        const description = record.desc.toLocaleLowerCase(language);
        assert.ok(
          description.includes(descriptionTokens[language][index]),
          `${language}/${id}: description does not match ${record.title}`
        );
        assert.deepEqual(record.keywords, [record.title, record.category], `${language}/${id}: keywords`);
      });
    });
  }

  it('returns only the intended technology records for Python and JavaScript', () => {
    assert.deepEqual(searchNeoFindDatabase('Python', 'en').map(item => item.id), ['N0006']);
    assert.deepEqual(searchNeoFindDatabase('JavaScript', 'en').map(item => item.id), ['N0005']);
    assert.deepEqual(searchNeoFindDatabase('Minecraft', 'en').map(item => item.id), ['N0021']);
    assert.equal(searchNeoFindDatabase('Minecraft', 'en')[0].category, 'Games');
  });

  it('uses Spanish rather than a French fragment in es/N0060', () => {
    const record = data.es.find(item => item.id === 'N0060');
    assert.ok(record.desc.includes('que tiene exactamente'));
    assert.ok(!record.desc.includes('possède'));
  });
});

// Knowledge base — factual QA beyond discourse.js / entities.js.
//
// discourse.js already owns: capitals, currencies, chemical symbols,
// polygon sides, plain arithmetic, unit conversions, and a small
// canonical fact table (Eiffel Tower height, Everest, moon landing…).
// entities.js owns opinion takes/stance for 28 artists/games/etc.
// This module deliberately does NOT duplicate that data. It adds:
//   * 200+ factual entities (artists/games/anime/sports/brands/tech/
//     science/history/geography) with origin, year and creator
//     relations, answerable as who/what/when/where/who-made-it.
//   * Extra fact-QA patterns (who/when/where/what year/how many).
//   * Multi-step math word problems (ages, rates, percentages,
//     averages, trains meeting, discount+tax/tip, fractions).
//   * Logic: simple syllogisms, ordering puzzles, true/false.
//   * Basic code questions: concept explanations + safe prediction
//     of simple JS snippet output (own parser, never eval).
//   * Language detection (en/es/fr/de/pt/it/nl/ja/ko/zh/ar/ru/hi)
//     via script + stopwords, and a common-phrase translation dict.
// Honest null when unknown — never fabricate. Volatile facts (prices,
// current teams/charts/officeholders, scores) are not stored at all.
//
// Export: answerKnowledge(text) -> { answer, confidence, kind } | null
//         detectLanguage(text)  -> { code, lang, language, confidence } | null

// ------------------------------------------------------------------
// Entities. Row: [name, category, fact, from, yearPhrase, creator, aliases]
//   from       place of origin / birth / HQ / location (or null)
//   yearPhrase e.g. 'born in 1986', 'founded in 1976', 'released in 2011'
//   creator    [role, who] e.g. ['developed by', 'Mojang'] (or null)
// Facts are stable only: no current teams, prices, or chart positions.
// ------------------------------------------------------------------
const ROWS = [
  // --- artists -----------------------------------------------------
  ['Drake', 'artist', 'Drake is a Canadian rapper and singer from Toronto, known for albums like Take Care, Views and Certified Lover Boy, and for co-founding the OVO label.', 'Toronto, Canada', 'born in 1986', null, []],
  ['Kendrick Lamar', 'artist', 'Kendrick Lamar is an American rapper from Compton, California, known for To Pimp a Butterfly and DAMN.; he won a Pulitzer Prize for music in 2018.', 'Compton, California', 'born in 1987', null, ['kendrick']],
  ['Kanye West', 'artist', 'Kanye West, now known as Ye, is an American rapper and producer known for The College Dropout, Graduation and My Beautiful Dark Twisted Fantasy, and for the Yeezy fashion line.', 'Chicago, Illinois', 'born in 1977', null, ['kanye', 'ye']],
  ['Taylor Swift', 'artist', 'Taylor Swift is an American singer-songwriter known for country-to-pop crossover albums like 1989 and Folklore, her re-recorded "Taylor\'s Version" albums, and the Eras Tour.', 'West Reading, Pennsylvania', 'born in 1989', null, []],
  ['Beyoncé', 'artist', 'Beyoncé is an American singer known for Destiny\'s Child, solo albums like Lemonade and Renaissance, and record-setting Grammy wins.', 'Houston, Texas', 'born in 1981', null, ['beyonce']],
  ['Rihanna', 'artist', 'Rihanna is a Barbadian singer known for hits like Umbrella and Work, and for founding the Fenty Beauty cosmetics brand.', 'Saint Michael, Barbados', 'born in 1988', null, []],
  ['Eminem', 'artist', 'Eminem is an American rapper from Detroit known for The Slim Shady LP, The Marshall Mathers LP and the song Lose Yourself.', 'Detroit, Michigan', 'born in 1972', null, ['slim shady', 'marshall mathers']],
  ['Jay-Z', 'artist', 'Jay-Z is an American rapper and businessman from Brooklyn, New York, known for Reasonable Doubt and The Blueprint, and for founding Roc Nation.', 'Brooklyn, New York', 'born in 1969', null, ['jay z']],
  ['Nas', 'artist', 'Nas is an American rapper from Queens, New York, whose 1994 debut Illmatic is widely regarded as a landmark hip-hop album.', 'Queens, New York', 'born in 1973', null, []],
  ['Tupac Shakur', 'artist', 'Tupac Shakur was an American rapper and actor known for All Eyez on Me and songs like California Love; he was killed in 1996.', 'New York City', 'born in 1971', null, ['tupac', '2pac']],
  ['The Notorious B.I.G.', 'artist', 'The Notorious B.I.G., also called Biggie Smalls, was an American rapper from Brooklyn known for Ready to Die; he was killed in 1997.', 'Brooklyn, New York', 'born in 1972', null, ['biggie', 'notorious big', 'biggie smalls']],
  ['Michael Jackson', 'artist', 'Michael Jackson was an American singer called the King of Pop, known for Thriller — the best-selling album of all time — and the moonwalk.', 'Gary, Indiana', 'born in 1958', null, []],
  ['Prince', 'artist', 'Prince was an American musician known for Purple Rain, his virtuoso guitar playing, and writing hits for other artists as well as himself.', 'Minneapolis, Minnesota', 'born in 1958', null, []],
  ['Madonna', 'artist', 'Madonna is an American singer called the Queen of Pop, known for Like a Prayer, Vogue, and decades of reinvention.', 'Bay City, Michigan', 'born in 1958', null, []],
  ['Adele', 'artist', 'Adele is an English singer-songwriter known for albums 21, 25 and 30 and songs like Rolling in the Deep and Hello.', 'London, England', 'born in 1988', null, []],
  ['Ed Sheeran', 'artist', 'Ed Sheeran is an English singer-songwriter known for Shape of You, Perfect, and building songs live with a loop pedal.', 'Halifax, England', 'born in 1991', null, []],
  ['Ariana Grande', 'artist', 'Ariana Grande is an American singer and actress known for Thank U, Next, Positions, and playing Glinda in the Wicked films.', 'Boca Raton, Florida', 'born in 1993', null, []],
  ['Bruno Mars', 'artist', 'Bruno Mars is an American singer and producer known for Uptown Funk, 24K Magic, and the duo Silk Sonic with Anderson .Paak.', 'Honolulu, Hawaii', 'born in 1985', null, []],
  ['Lady Gaga', 'artist', 'Lady Gaga is an American singer and actress known for Poker Face, Bad Romance, and her Oscar-winning song Shallow from A Star Is Born.', 'New York City', 'born in 1986', null, []],
  ['Billie Eilish', 'artist', 'Billie Eilish is an American singer known for Bad Guy and Happier Than Ever, made largely with her brother Finneas.', 'Los Angeles, California', 'born in 2001', null, []],
  ['The Weeknd', 'artist', 'The Weeknd, real name Abel Tesfaye, is a Canadian singer from Toronto known for Blinding Lights and the After Hours album.', 'Toronto, Canada', 'born in 1990', null, ['weeknd', 'abel tesfaye']],
  ['Travis Scott', 'artist', 'Travis Scott is an American rapper from Houston known for Astroworld and Utopia and the Cactus Jack label.', 'Houston, Texas', 'born in 1991', null, []],
  ['Playboi Carti', 'artist', 'Playboi Carti is an American rapper from Atlanta known for Die Lit, Whole Lotta Red, and the Opium label.', 'Atlanta, Georgia', 'born in 1996', null, ['carti']],
  ['Future', 'artist', 'Future is an American rapper from Atlanta known for DS2 and popularizing a melodic, Auto-Tune-heavy trap style.', 'Atlanta, Georgia', 'born in 1983', null, []],
  ['Lil Baby', 'artist', 'Lil Baby is an American rapper from Atlanta known for My Turn and the song The Bigger Picture.', 'Atlanta, Georgia', 'born in 1994', null, []],
  ['21 Savage', 'artist', '21 Savage is a British-born, Atlanta-raised rapper known for Savage Mode, I Am > I Was, and Her Loss with Drake.', 'London, England', 'born in 1992', null, []],
  ['Nicki Minaj', 'artist', 'Nicki Minaj is a Trinidadian-born American rapper known for Pink Friday, Super Bass, and her animated alter egos.', 'Port of Spain, Trinidad and Tobago', 'born in 1982', null, ['nicki']],
  ['J. Cole', 'artist', 'J. Cole is an American rapper from Fayetteville, North Carolina, known for 2014 Forest Hills Drive and founding Dreamville Records.', 'Frankfurt, Germany', 'born in 1985', null, ['j cole']],
  ['Tyler, the Creator', 'artist', 'Tyler, the Creator is an American rapper and producer from Los Angeles known for Igor and Call Me If You Get Lost, and co-founding Odd Future.', 'Los Angeles, California', 'born in 1991', null, ['tyler the creator']],
  ['Frank Ocean', 'artist', 'Frank Ocean is an American singer known for Channel Orange and Blonde, and for famously long gaps between albums.', 'Long Beach, California', 'born in 1987', null, []],
  ['SZA', 'artist', 'SZA is an American singer known for Ctrl and SOS, signed to Top Dawg Entertainment.', 'St. Louis, Missouri', 'born in 1989', null, []],
  ['Bad Bunny', 'artist', 'Bad Bunny is a Puerto Rican singer and rapper known for Un Verano Sin Ti and bringing Spanish-language reggaeton and trap to global charts.', 'Vega Baja, Puerto Rico', 'born in 1994', null, []],
  ['Shakira', 'artist', 'Shakira is a Colombian singer known for Hips Don\'t Lie and the 2010 World Cup song Waka Waka.', 'Barranquilla, Colombia', 'born in 1977', null, []],
  ['BTS', 'artist', 'BTS is a South Korean boy band of seven members known for Dynamite and Butter, and for leading K-pop\'s global breakthrough.', 'Seoul, South Korea', 'formed in 2010', null, []],
  ['Blackpink', 'artist', 'Blackpink is a South Korean girl group of four members — Jisoo, Jennie, Rosé and Lisa — known for Kill This Love and How You Like That.', 'Seoul, South Korea', 'formed in 2016', null, []],
  ['The Beatles', 'artist', 'The Beatles were an English rock band — John Lennon, Paul McCartney, George Harrison and Ringo Starr — widely considered the most influential band in popular music.', 'Liverpool, England', 'formed in 1960', null, ['beatles']],
  ['Queen', 'artist', 'Queen is an English rock band fronted by Freddie Mercury, known for Bohemian Rhapsody and We Will Rock You.', 'London, England', 'formed in 1970', null, []],
  ['Bob Marley', 'artist', 'Bob Marley was a Jamaican reggae musician known for No Woman, No Cry, One Love, and spreading reggae worldwide.', 'Nine Mile, Jamaica', 'born in 1945', null, []],
  ['Whitney Houston', 'artist', 'Whitney Houston was an American singer known for I Will Always Love You and one of the most acclaimed voices in pop history.', 'Newark, New Jersey', 'born in 1963', null, []],
  ['David Bowie', 'artist', 'David Bowie was an English musician known for Space Oddity, Heroes, and constantly reinventing his sound and image.', 'London, England', 'born in 1947', null, []],
  ['Elton John', 'artist', 'Elton John is an English singer and pianist known for Rocket Man, Tiny Dancer, and the Lion King soundtrack.', 'Pinner, England', 'born in 1947', null, []],
  // --- games -------------------------------------------------------
  ['Minecraft', 'game', 'Minecraft is a sandbox game about mining, crafting and building in a blocky procedurally generated world; it is the best-selling video game of all time.', 'Sweden', 'released in 2011', ['created by', 'Markus "Notch" Persson and Mojang'], []],
  ['Fortnite', 'game', 'Fortnite is a battle-royale and building game by Epic Games known for its live events, skins and dances.', 'United States', 'released in 2017', ['developed by', 'Epic Games'], []],
  ['Valorant', 'game', 'Valorant is a 5v5 tactical shooter by Riot Games where agents have special abilities alongside gunplay.', 'United States', 'released in 2020', ['developed by', 'Riot Games'], []],
  ['Roblox', 'game', 'Roblox is a platform where users build and play millions of user-made games, hugely popular with younger players.', 'United States', 'released in 2006', ['developed by', 'Roblox Corporation'], []],
  ['Grand Theft Auto', 'game', 'Grand Theft Auto is an open-world crime game series by Rockstar Games; GTA V, set in Los Santos, is one of the best-selling games ever.', 'United Kingdom', 'first released in 1997', ['developed by', 'Rockstar Games'], ['gta', 'gta v', 'gta 5']],
  ['Call of Duty', 'game', 'Call of Duty is a military first-person shooter series known for fast multiplayer, Zombies mode and the Warzone battle royale.', 'United States', 'first released in 2003', ['developed by', 'Infinity Ward and other Activision studios'], ['cod']],
  ['League of Legends', 'game', 'League of Legends is a 5v5 MOBA where teams destroy the enemy Nexus; it is one of the biggest esports in the world.', 'United States', 'released in 2009', ['developed by', 'Riot Games'], ['lol', 'league']],
  ['Dota 2', 'game', 'Dota 2 is a 5v5 MOBA by Valve, successor to the Warcraft III mod Defense of the Ancients, known for The International tournament.', 'United States', 'released in 2013', ['developed by', 'Valve'], []],
  ['Counter-Strike', 'game', 'Counter-Strike is a tactical FPS where terrorists and counter-terrorists fight over bomb sites; it began as a Half-Life mod.', 'United States', 'first released in 2000', ['developed by', 'Valve'], ['cs2', 'counter strike']],
  ['Apex Legends', 'game', 'Apex Legends is a free-to-play battle royale set in the Titanfall universe, with character-based Legends and squad ping communication.', 'United States', 'released in 2019', ['developed by', 'Respawn Entertainment'], ['apex']],
  ['Overwatch', 'game', 'Overwatch is a team-based hero shooter by Blizzard; its sequel Overwatch 2 moved to 5v5 and free-to-play.', 'United States', 'released in 2016', ['developed by', 'Blizzard Entertainment'], ['overwatch 2']],
  ['Rocket League', 'game', 'Rocket League is a game of soccer played with rocket-powered cars.', 'United States', 'released in 2015', ['developed by', 'Psyonix'], []],
  ['Mario Kart', 'game', 'Mario Kart is Nintendo\'s kart-racing series featuring Mario characters, items like shells and bananas, and Rainbow Road.', 'Japan', 'first released in 1992', ['developed by', 'Nintendo'], []],
  ['Super Mario Bros.', 'game', 'Super Mario Bros. is the side-scrolling platformer that made Mario a household name and helped revive the game industry after the 1983 crash.', 'Japan', 'released in 1985', ['developed by', 'Nintendo'], ['super mario', 'mario']],
  ['The Legend of Zelda', 'game', 'The Legend of Zelda is Nintendo\'s adventure series starring Link, often rescuing Princess Zelda in the land of Hyrule.', 'Japan', 'first released in 1986', ['created by', 'Shigeru Miyamoto and Takashi Tezuka at Nintendo'], ['zelda']],
  ['Pokémon', 'game', 'Pokémon is a franchise about catching and training creatures called Pokémon; the games began on Game Boy with Red and Green.', 'Japan', 'first released in 1996', ['created by', 'Satoshi Tajiri and Game Freak'], ['pokemon']],
  ['Elden Ring', 'game', 'Elden Ring is an open-world action RPG by FromSoftware, made with author George R.R. Martin contributing to its world.', 'Japan', 'released in 2022', ['developed by', 'FromSoftware'], []],
  ['Dark Souls', 'game', 'Dark Souls is a notoriously difficult action RPG series by FromSoftware that spawned the "Soulslike" genre.', 'Japan', 'first released in 2011', ['developed by', 'FromSoftware'], []],
  ['God of War', 'game', 'God of War is an action series following Kratos; the 2018 reboot moved him into Norse mythology with his son Atreus.', 'United States', 'first released in 2005', ['developed by', 'Santa Monica Studio'], []],
  ['Red Dead Redemption 2', 'game', 'Red Dead Redemption 2 is Rockstar\'s open-world western about outlaw Arthur Morgan and the Van der Linde gang.', 'United States', 'released in 2018', ['developed by', 'Rockstar Games'], ['rdr2', 'red dead']],
  ['The Witcher 3', 'game', 'The Witcher 3: Wild Hunt is an open-world RPG about monster hunter Geralt of Rivia, based on Andrzej Sapkowski\'s books.', 'Poland', 'released in 2015', ['developed by', 'CD Projekt Red'], ['witcher 3', 'witcher']],
  ['Cyberpunk 2077', 'game', 'Cyberpunk 2077 is an open-world RPG set in Night City, based on the Cyberpunk tabletop role-playing game.', 'Poland', 'released in 2020', ['developed by', 'CD Projekt Red'], []],
  ['Halo', 'game', 'Halo is a sci-fi shooter series starring Master Chief, and was the flagship franchise of the original Xbox.', 'United States', 'first released in 2001', ['developed by', 'Bungie'], []],
  ['World of Warcraft', 'game', 'World of Warcraft is Blizzard\'s massively multiplayer online RPG set in Azeroth, which defined the MMORPG genre in the 2000s.', 'United States', 'released in 2004', ['developed by', 'Blizzard Entertainment'], ['wow']],
  ['Among Us', 'game', 'Among Us is a social-deduction game where crewmates complete tasks while hidden impostors sabotage and eliminate them.', 'United States', 'released in 2018', ['developed by', 'Innersloth'], []],
  ['Genshin Impact', 'game', 'Genshin Impact is a free-to-play open-world action RPG with elemental combat and a gacha character system.', 'China', 'released in 2020', ['developed by', 'HoYoverse (miHoYo)'], ['genshin']],
  ['Street Fighter', 'game', 'Street Fighter is Capcom\'s fighting-game series featuring Ryu, Chun-Li and the Hadouken; Street Fighter II popularized the genre.', 'Japan', 'first released in 1987', ['developed by', 'Capcom'], []],
  ['Mortal Kombat', 'game', 'Mortal Kombat is a fighting-game series known for its gore and Fatality finishing moves.', 'United States', 'first released in 1992', ['created by', 'Ed Boon and John Tobias'], []],
  ['Tetris', 'game', 'Tetris is the falling-block puzzle game where you clear lines with tetrominoes; it is one of the best-selling games ever.', 'Soviet Union', 'released in 1984', ['created by', 'Alexey Pajitnov'], []],
  ['Pac-Man', 'game', 'Pac-Man is the arcade game where you eat pellets and avoid ghosts Blinky, Pinky, Inky and Clyde.', 'Japan', 'released in 1980', ['developed by', 'Namco'], ['pac man']],
  ['Animal Crossing', 'game', 'Animal Crossing is Nintendo\'s life-simulation series about living in a village of animal neighbors and paying off a loan to Tom Nook.', 'Japan', 'first released in 2001', ['developed by', 'Nintendo'], []],
  ['Stardew Valley', 'game', 'Stardew Valley is a farming life-sim RPG largely made by one developer, Eric "ConcernedApe" Barone.', 'United States', 'released in 2016', ['developed by', 'Eric Barone (ConcernedApe)'], []],
  ['Chess', 'game', 'Chess is a two-player strategy board game on an 8×8 board where the goal is to checkmate the opposing king.', 'India', 'originated around the 6th century', null, []],
  ['Sonic the Hedgehog', 'game', 'Sonic the Hedgehog is Sega\'s fast blue hedgehog mascot and star of a long-running platformer series.', 'Japan', 'first released in 1991', ['developed by', 'Sega'], ['sonic']],
  // --- anime -------------------------------------------------------
  ['Naruto', 'anime', 'Naruto is an anime and manga about a young ninja who dreams of becoming Hokage, leader of the Hidden Leaf Village.', 'Japan', 'manga began in 1999', ['created by', 'Masashi Kishimoto'], []],
  ['One Piece', 'anime', 'One Piece is an anime and manga about Monkey D. Luffy and the Straw Hat Pirates searching for the legendary One Piece treasure.', 'Japan', 'manga began in 1997', ['created by', 'Eiichiro Oda'], []],
  ['Jujutsu Kaisen', 'anime', 'Jujutsu Kaisen is an anime and manga about Yuji Itadori, a student who hosts the cursed spirit Sukuna and trains as a jujutsu sorcerer.', 'Japan', 'manga began in 2018', ['created by', 'Gege Akutami'], ['jjk']],
  ['Dragon Ball', 'anime', 'Dragon Ball is an anime and manga following Goku, from a child martial artist to a defender of Earth against ever-stronger foes.', 'Japan', 'manga began in 1984', ['created by', 'Akira Toriyama'], ['dragon ball z', 'dbz']],
  ['Attack on Titan', 'anime', 'Attack on Titan is an anime and manga about humanity living behind giant walls to survive man-eating Titans, following Eren Yeager.', 'Japan', 'manga began in 2009', ['created by', 'Hajime Isayama'], ['aot', 'shingeki no kyojin']],
  ['Demon Slayer', 'anime', 'Demon Slayer: Kimetsu no Yaiba follows Tanjiro Kamado, who joins the Demon Slayer Corps after his family is attacked and his sister Nezuko becomes a demon.', 'Japan', 'manga began in 2016', ['created by', 'Koyoharu Gotouge'], ['kimetsu no yaiba']],
  ['My Hero Academia', 'anime', 'My Hero Academia is set in a world where most people have superpowers called Quirks, following Izuku Midoriya training to be a hero.', 'Japan', 'manga began in 2014', ['created by', 'Kohei Horikoshi'], ['mha', 'boku no hero academia']],
  ['Death Note', 'anime', 'Death Note is about Light Yagami, a student who finds a notebook that kills anyone whose name is written in it, and the detective L hunting him.', 'Japan', 'manga began in 2003', ['written by', 'Tsugumi Ohba and illustrated by Takeshi Obata'], []],
  ['Fullmetal Alchemist', 'anime', 'Fullmetal Alchemist follows brothers Edward and Alphonse Elric, alchemists searching for the Philosopher\'s Stone after a failed human transmutation.', 'Japan', 'manga began in 2001', ['created by', 'Hiromu Arakawa'], ['fma', 'fmab']],
  ['Hunter x Hunter', 'anime', 'Hunter x Hunter follows Gon Freecss, a boy who becomes a Hunter to find his father, in a world of Nen abilities.', 'Japan', 'manga began in 1998', ['created by', 'Yoshihiro Togashi'], ['hxh']],
  ['Bleach', 'anime', 'Bleach follows Ichigo Kurosaki, a teenager who gains Soul Reaper powers and fights evil spirits called Hollows.', 'Japan', 'manga began in 2001', ['created by', 'Tite Kubo'], []],
  ['Chainsaw Man', 'anime', 'Chainsaw Man follows Denji, a poor devil hunter who merges with his devil dog Pochita and can transform into a chainsaw-wielding hybrid.', 'Japan', 'manga began in 2018', ['created by', 'Tatsuki Fujimoto'], ['csm']],
  ['Spy x Family', 'anime', 'Spy x Family is about a spy, an assassin and a telepathic girl who form a fake family, each hiding their secret from the others.', 'Japan', 'manga began in 2019', ['created by', 'Tatsuya Endo'], ['spy family']],
  ['Cowboy Bebop', 'anime', 'Cowboy Bebop is a sci-fi anime about bounty hunters aboard the spaceship Bebop, famous for its jazz soundtrack.', 'Japan', 'first aired in 1998', ['directed by', 'Shinichiro Watanabe'], []],
  ['Neon Genesis Evangelion', 'anime', 'Neon Genesis Evangelion is a mecha anime about teenagers piloting giant Evangelions against beings called Angels.', 'Japan', 'first aired in 1995', ['created by', 'Hideaki Anno'], ['evangelion']],
  ['Spirited Away', 'anime', 'Spirited Away is a Studio Ghibli film about a girl trapped in a bathhouse for spirits; it won the Academy Award for Best Animated Feature.', 'Japan', 'released in 2001', ['directed by', 'Hayao Miyazaki'], []],
  ['Your Name', 'anime', 'Your Name is an anime film about a Tokyo boy and a small-town girl who mysteriously begin swapping bodies.', 'Japan', 'released in 2016', ['directed by', 'Makoto Shinkai'], []],
  ['Sailor Moon', 'anime', 'Sailor Moon is a magical-girl anime about Usagi Tsukino and the Sailor Guardians fighting evil in the name of the Moon.', 'Japan', 'manga began in 1991', ['created by', 'Naoko Takeuchi'], []],
  ['One Punch Man', 'anime', 'One Punch Man follows Saitama, a hero so strong he defeats any enemy with a single punch — and is bored because of it.', 'Japan', 'webcomic began in 2009', ['created by', 'ONE'], ['opm']],
  ['Vinland Saga', 'anime', 'Vinland Saga is a Viking-era manga and anime following Thorfinn, from child soldier bent on revenge to a man seeking a land without war.', 'Japan', 'manga began in 2005', ['created by', 'Makoto Yukimura'], []],
  ['Berserk', 'anime', 'Berserk is a dark-fantasy manga following Guts, a lone swordsman with an enormous blade in a brutal medieval world.', 'Japan', 'manga began in 1989', ['created by', 'Kentaro Miura'], []],
  ['JoJo\'s Bizarre Adventure', 'anime', 'JoJo\'s Bizarre Adventure follows generations of the Joestar family, known for Stands, dramatic poses and inventive battles.', 'Japan', 'manga began in 1987', ['created by', 'Hirohiko Araki'], ['jojo', 'jjba']],
  ['Tokyo Ghoul', 'anime', 'Tokyo Ghoul follows Ken Kaneki, a student who becomes half-ghoul and must survive in Tokyo\'s hidden ghoul society.', 'Japan', 'manga began in 2011', ['created by', 'Sui Ishida'], []],
  ['Haikyuu', 'anime', 'Haikyuu!! is a sports anime about high-school volleyball, following short but springy spiker Shoyo Hinata.', 'Japan', 'manga began in 2012', ['created by', 'Haruichi Furudate'], []],
  ['Akira', 'anime', 'Akira is a landmark cyberpunk anime film set in Neo-Tokyo, following biker Kaneda and his friend Tetsuo\'s psychic awakening.', 'Japan', 'released in 1988', ['directed by', 'Katsuhiro Otomo'], []],
  ['Studio Ghibli', 'anime', 'Studio Ghibli is a Japanese animation studio known for My Neighbor Totoro, Spirited Away and Princess Mononoke.', 'Tokyo, Japan', 'founded in 1985', ['founded by', 'Hayao Miyazaki, Isao Takahata and Toshio Suzuki'], ['ghibli']],
  // --- sports ------------------------------------------------------
  ['LeBron James', 'sports', 'LeBron James is an American basketball player, a four-time NBA champion and the NBA\'s all-time leading scorer.', 'Akron, Ohio', 'born in 1984', null, ['lebron']],
  ['Lionel Messi', 'sports', 'Lionel Messi is an Argentine footballer who won the 2022 World Cup with Argentina and a record eight Ballon d\'Or awards.', 'Rosario, Argentina', 'born in 1987', null, ['messi']],
  ['Cristiano Ronaldo', 'sports', 'Cristiano Ronaldo is a Portuguese footballer known as CR7, famous for his goal-scoring records and the "Siu" celebration.', 'Funchal, Madeira, Portugal', 'born in 1985', null, ['ronaldo', 'cr7']],
  ['Neymar', 'sports', 'Neymar is a Brazilian footballer known for his dribbling flair and time at Barcelona and Paris Saint-Germain.', 'Mogi das Cruzes, Brazil', 'born in 1992', null, []],
  ['Kylian Mbappé', 'sports', 'Kylian Mbappé is a French footballer who won the 2018 World Cup as a teenager and is known for explosive pace.', 'Paris, France', 'born in 1998', null, ['mbappe']],
  ['Stephen Curry', 'sports', 'Stephen Curry is an American basketball player whose three-point shooting transformed the NBA; he won four championships with Golden State.', 'Akron, Ohio', 'born in 1988', null, ['curry', 'steph curry']],
  ['Michael Jordan', 'sports', 'Michael Jordan is an American basketball player who won six NBA championships with the Chicago Bulls and built the Air Jordan brand.', 'Brooklyn, New York', 'born in 1963', null, ['jordan']],
  ['Kobe Bryant', 'sports', 'Kobe Bryant was an American basketball player who won five NBA championships with the Los Angeles Lakers; he died in a helicopter crash in 2020.', 'Philadelphia, Pennsylvania', 'born in 1978', null, ['kobe']],
  ['Shaquille O\'Neal', 'sports', 'Shaquille O\'Neal is a former American basketball center, a four-time NBA champion known for overwhelming power in the paint.', 'Newark, New Jersey', 'born in 1972', null, ['shaq']],
  ['Tom Brady', 'sports', 'Tom Brady is a former American football quarterback who won seven Super Bowls, more than any other player.', 'San Mateo, California', 'born in 1977', null, []],
  ['Patrick Mahomes', 'sports', 'Patrick Mahomes is an American football quarterback for Kansas City, known for no-look passes and multiple Super Bowl wins.', 'Tyler, Texas', 'born in 1995', null, ['mahomes']],
  ['Serena Williams', 'sports', 'Serena Williams is an American tennis player who won 23 Grand Slam singles titles, the most in the Open Era.', 'Saginaw, Michigan', 'born in 1981', null, []],
  ['Rafael Nadal', 'sports', 'Rafael Nadal is a Spanish tennis player known as the King of Clay, with a record 14 French Open titles.', 'Manacor, Mallorca, Spain', 'born in 1986', null, ['nadal']],
  ['Roger Federer', 'sports', 'Roger Federer is a Swiss tennis player who won 20 Grand Slam singles titles and was long ranked world No. 1.', 'Basel, Switzerland', 'born in 1981', null, ['federer']],
  ['Novak Djokovic', 'sports', 'Novak Djokovic is a Serbian tennis player holding the record for most Grand Slam singles titles in men\'s tennis.', 'Belgrade, Serbia', 'born in 1987', null, ['djokovic']],
  ['Usain Bolt', 'sports', 'Usain Bolt is a Jamaican sprinter, the fastest man in history, holding the 100m and 200m world records.', 'Sherwood Content, Jamaica', 'born in 1986', null, []],
  ['Muhammad Ali', 'sports', 'Muhammad Ali was an American boxer and activist, a three-time heavyweight champion famous for "float like a butterfly, sting like a bee".', 'Louisville, Kentucky', 'born in 1942', null, ['ali']],
  ['Mike Tyson', 'sports', 'Mike Tyson is an American former boxer who became the youngest heavyweight champion in history at age 20.', 'Brooklyn, New York', 'born in 1966', null, ['tyson']],
  ['Simone Biles', 'sports', 'Simone Biles is an American gymnast, the most decorated gymnast in World Championships history.', 'Columbus, Ohio', 'born in 1997', null, []],
  ['Tiger Woods', 'sports', 'Tiger Woods is an American golfer who won 15 major championships and transformed golf\'s popularity.', 'Cypress, California', 'born in 1975', null, []],
  ['Wayne Gretzky', 'sports', 'Wayne Gretzky is a Canadian former hockey player nicknamed "The Great One", holding most NHL scoring records.', 'Brantford, Canada', 'born in 1961', null, ['gretzky']],
  ['Shohei Ohtani', 'sports', 'Shohei Ohtani is a Japanese baseball player famous for both elite pitching and hitting, a two-way role unseen since Babe Ruth.', 'Oshu, Japan', 'born in 1994', null, ['ohtani']],
  ['Lewis Hamilton', 'sports', 'Lewis Hamilton is a British Formula 1 driver, a seven-time world champion tied with Michael Schumacher for the most titles.', 'Stevenage, England', 'born in 1985', null, []],
  ['Max Verstappen', 'sports', 'Max Verstappen is a Dutch Formula 1 driver who became the youngest race winner in F1 history at 18.', 'Hasselt, Belgium', 'born in 1997', null, ['verstappen']],
  ['Erling Haaland', 'sports', 'Erling Haaland is a Norwegian football striker known for record-breaking goal scoring in England\'s Premier League.', 'Leeds, England', 'born in 2000', null, ['haaland']],
  ['Kevin Durant', 'sports', 'Kevin Durant is an American basketball player, a two-time NBA champion and one of the most efficient scorers ever.', 'Washington, D.C.', 'born in 1988', null, ['kd']],
  ['Giannis Antetokounmpo', 'sports', 'Giannis Antetokounmpo, the "Greek Freak", is a Greek basketball player who led Milwaukee to the 2021 NBA championship.', 'Athens, Greece', 'born in 1994', null, ['giannis']],
  ['Luka Dončić', 'sports', 'Luka Dončić is a Slovenian basketball player known for step-back threes and triple-doubles; he starred at Real Madrid as a teenager.', 'Ljubljana, Slovenia', 'born in 1999', null, ['luka', 'doncic']],
  ['Nikola Jokić', 'sports', 'Nikola Jokić is a Serbian basketball center, a multiple-time NBA MVP famous for passing like a guard.', 'Sombor, Serbia', 'born in 1995', null, ['jokic']],
];

ROWS.push(...[
  // --- brands ------------------------------------------------------
  ['Nike', 'brand', 'Nike is an American sportswear company known for the Swoosh logo, Air Jordan shoes, and the slogan "Just Do It".', 'Beaverton, Oregon', 'founded in 1964', ['founded by', 'Bill Bowerman and Phil Knight'], []],
  ['Adidas', 'brand', 'Adidas is a German sportswear company known for its three stripes; it split from the Dassler brothers\' original shoe business, whose other half became Puma.', 'Herzogenaurach, Germany', 'founded in 1949', ['founded by', 'Adolf Dassler'], []],
  ['Apple', 'brand', 'Apple is an American technology company known for the iPhone, Mac, iPad and AirPods.', 'Cupertino, California', 'founded in 1976', ['founded by', 'Steve Jobs, Steve Wozniak and Ronald Wayne'], []],
  ['Samsung', 'brand', 'Samsung is a South Korean conglomerate best known abroad for Galaxy phones, TVs and memory chips.', 'Suwon, South Korea', 'founded in 1938', ['founded by', 'Lee Byung-chul'], []],
  ['Sony', 'brand', 'Sony is a Japanese company known for PlayStation, cameras, headphones, movies and music.', 'Tokyo, Japan', 'founded in 1946', ['founded by', 'Masaru Ibuka and Akio Morita'], []],
  ['Microsoft', 'brand', 'Microsoft is an American technology company known for Windows, Office, Xbox and Azure cloud services.', 'Redmond, Washington', 'founded in 1975', ['founded by', 'Bill Gates and Paul Allen'], []],
  ['Google', 'brand', 'Google is an American technology company known for its search engine, YouTube, Android and Gmail.', 'Mountain View, California', 'founded in 1998', ['founded by', 'Larry Page and Sergey Brin'], []],
  ['Amazon', 'brand', 'Amazon is an American company that began as an online bookstore and grew into e-commerce and the AWS cloud platform.', 'Seattle, Washington', 'founded in 1994', ['founded by', 'Jeff Bezos'], []],
  ['Meta', 'brand', 'Meta is the American company behind Facebook, Instagram, WhatsApp and Threads; it was renamed from Facebook, Inc. in 2021.', 'Menlo Park, California', 'founded in 2004', ['founded by', 'Mark Zuckerberg and co-founders at Harvard'], ['facebook']],
  ['Netflix', 'brand', 'Netflix is a streaming service that began as a DVD-by-mail rental company before moving to online video and original series.', 'Los Gatos, California', 'founded in 1997', ['founded by', 'Reed Hastings and Marc Randolph'], []],
  ['Disney', 'brand', 'Disney is an American entertainment company known for animated films, Pixar, Marvel, Star Wars and its theme parks.', 'Burbank, California', 'founded in 1923', ['founded by', 'Walt Disney and Roy Disney'], ['walt disney']],
  ['Coca-Cola', 'brand', 'Coca-Cola is a carbonated soft drink created in Atlanta; the Coca-Cola Company sells it in more than 200 countries and territories.', 'Atlanta, Georgia', 'created in 1886', ['created by', 'pharmacist John Pemberton'], ['coke']],
  ['McDonald\'s', 'brand', 'McDonald\'s is the world\'s largest fast-food chain by revenue, known for the Big Mac and golden arches.', 'Chicago, Illinois', 'founded in 1940', ['founded by', 'Richard and Maurice McDonald'], ['mcdonalds']],
  ['Starbucks', 'brand', 'Starbucks is a coffeehouse chain that began in Seattle\'s Pike Place Market and popularized espresso drinks in the US.', 'Seattle, Washington', 'founded in 1971', ['founded by', 'Jerry Baldwin, Zev Siegl and Gordon Bowker'], []],
  ['IKEA', 'brand', 'IKEA is a Swedish furniture retailer known for flat-pack furniture, showroom mazes and Swedish meatballs.', 'Älmhult, Sweden', 'founded in 1943', ['founded by', 'Ingvar Kamprad'], []],
  ['Toyota', 'brand', 'Toyota is a Japanese automaker, one of the world\'s largest, known for the Corolla and the Prius hybrid.', 'Toyota City, Japan', 'founded in 1937', ['founded by', 'Kiichiro Toyoda'], []],
  ['Ford', 'brand', 'Ford is an American automaker whose Model T and moving assembly line made cars affordable to ordinary people.', 'Dearborn, Michigan', 'founded in 1903', ['founded by', 'Henry Ford'], []],
  ['BMW', 'brand', 'BMW is a German automaker known for sporty luxury cars and motorcycles; its name stands for Bayerische Motoren Werke.', 'Munich, Germany', 'founded in 1916', null, []],
  ['Mercedes-Benz', 'brand', 'Mercedes-Benz is a German luxury automaker; Karl Benz built the first practical automobile in 1885.', 'Stuttgart, Germany', 'founded in 1926', null, ['mercedes']],
  ['Gucci', 'brand', 'Gucci is an Italian luxury fashion house known for its double-G logo and horsebit loafers.', 'Florence, Italy', 'founded in 1921', ['founded by', 'Guccio Gucci'], []],
  ['Louis Vuitton', 'brand', 'Louis Vuitton is a French luxury house known for its monogram canvas bags and trunks.', 'Paris, France', 'founded in 1854', ['founded by', 'Louis Vuitton'], ['lv']],
  ['Spotify', 'brand', 'Spotify is a Swedish music-streaming service that helped shift the industry from downloads to streaming.', 'Stockholm, Sweden', 'founded in 2006', ['founded by', 'Daniel Ek and Martin Lorentzon'], []],
  ['YouTube', 'brand', 'YouTube is a video-sharing platform where anyone can upload videos; it was bought by Google in 2006.', 'San Bruno, California', 'founded in 2005', ['founded by', 'Steve Chen, Chad Hurley and Jawed Karim'], []],
  ['TikTok', 'brand', 'TikTok is a short-video app owned by Chinese company ByteDance, known for its recommendation feed.', 'Los Angeles and Singapore (ByteDance is based in Beijing)', 'launched internationally in 2017', ['developed by', 'ByteDance'], []],
  ['Instagram', 'brand', 'Instagram is a photo and video sharing app known for Stories and Reels; Facebook bought it in 2012.', 'Menlo Park, California', 'launched in 2010', ['founded by', 'Kevin Systrom and Mike Krieger'], ['ig']],
  ['Discord', 'brand', 'Discord is a chat platform built around servers with text and voice channels, originally aimed at gamers.', 'San Francisco, California', 'launched in 2015', ['founded by', 'Jason Citron and Stanislav Vishnevskiy'], []],
  ['Twitch', 'brand', 'Twitch is a livestreaming platform focused on gaming, spun out of Justin.tv and later bought by Amazon.', 'San Francisco, California', 'launched in 2011', null, []],
  ['PlayStation', 'brand', 'PlayStation is Sony\'s game console brand; the PS2 remains the best-selling home console of all time.', 'Japan', 'first released in 1994', ['developed by', 'Sony'], ['ps5', 'ps4']],
  ['Xbox', 'brand', 'Xbox is Microsoft\'s game console brand, launched to compete with PlayStation, along with the Game Pass subscription.', 'United States', 'first released in 2001', ['developed by', 'Microsoft'], []],
  ['Nintendo', 'brand', 'Nintendo is a Japanese game company behind Mario, Zelda, Pokémon partnerships and consoles from the NES to the Switch; it began as a playing-card maker.', 'Kyoto, Japan', 'founded in 1889', ['founded by', 'Fusajiro Yamauchi'], []],
  ['Tesla', 'brand', 'Tesla is an American electric-vehicle and energy company known for the Model 3 and Model Y.', 'Austin, Texas', 'founded in 2003', ['founded by', 'Martin Eberhard and Marc Tarpenning'], []],
  // --- tech --------------------------------------------------------
  ['iPhone', 'tech', 'The iPhone is Apple\'s smartphone line; the original combined a phone, iPod and internet communicator with a multi-touch screen.', 'United States', 'released in 2007', ['developed by', 'Apple'], []],
  ['Android', 'tech', 'Android is Google\'s mobile operating system, used by most of the world\'s smartphones and made by many manufacturers.', 'United States', 'released in 2008', ['developed by', 'Android Inc., later Google'], []],
  ['Windows', 'tech', 'Windows is Microsoft\'s operating system family, running most of the world\'s desktop PCs.', 'United States', 'first released in 1985', ['developed by', 'Microsoft'], []],
  ['macOS', 'tech', 'macOS is Apple\'s desktop operating system for Mac computers, originally released as Mac OS X.', 'United States', 'first released in 2001', ['developed by', 'Apple'], ['mac os']],
  ['Linux', 'tech', 'Linux is a free, open-source operating-system kernel that powers most servers, Android phones and supercomputers.', 'Finland', 'released in 1991', ['created by', 'Linus Torvalds'], []],
  ['JavaScript', 'tech', 'JavaScript is the programming language of the web browser, also used on servers via Node.js; despite the name it is not Java.', 'United States', 'created in 1995', ['created by', 'Brendan Eich at Netscape'], ['js']],
  ['Python', 'tech', 'Python is a readable, general-purpose programming language widely used for web backends, data science and AI.', 'Netherlands', 'first released in 1991', ['created by', 'Guido van Rossum'], []],
  ['Java', 'tech', 'Java is a programming language designed to "write once, run anywhere" on the Java Virtual Machine.', 'United States', 'released in 1995', ['developed by', 'James Gosling and Sun Microsystems'], []],
  ['C++', 'tech', 'C++ is a fast, low-level programming language used for games, browsers and systems software, extending the C language.', 'Denmark', 'released in 1985', ['created by', 'Bjarne Stroustrup'], ['cpp']],
  ['HTML', 'tech', 'HTML, HyperText Markup Language, is the standard language for structuring web pages with elements like headings, links and images.', 'Switzerland (CERN)', 'introduced in 1991', ['created by', 'Tim Berners-Lee'], []],
  ['CSS', 'tech', 'CSS, Cascading Style Sheets, controls how web pages look: layout, colors, fonts and spacing.', 'Switzerland (CERN)', 'first released in 1996', ['proposed by', 'Håkon Wium Lie'], []],
  ['Internet', 'tech', 'The Internet is the global network of networks connecting billions of devices using protocols like TCP/IP; it grew out of ARPANET.', 'United States', 'began as ARPANET in 1969', null, []],
  ['World Wide Web', 'tech', 'The World Wide Web is the system of linked web pages and sites accessed over the Internet, distinct from the Internet itself.', 'CERN, Switzerland', 'invented in 1989', ['invented by', 'Tim Berners-Lee'], ['web']],
  ['Wi-Fi', 'tech', 'Wi-Fi is wireless networking technology based on the IEEE 802.11 standards, letting devices connect without cables.', null, 'first standard released in 1997', null, ['wifi']],
  ['Bluetooth', 'tech', 'Bluetooth is short-range wireless technology for connecting headphones, keyboards and other accessories; it is named after a Viking king.', 'Sweden', 'invented in 1994', ['developed by', 'Ericsson engineers including Jaap Haartsen'], []],
  ['GPS', 'tech', 'GPS, the Global Positioning System, uses satellites to pinpoint locations anywhere on Earth.', 'United States', 'first satellite launched in 1978', ['developed by', 'the US Department of Defense'], []],
  ['USB', 'tech', 'USB, Universal Serial Bus, is the standard connector for charging and connecting devices; USB-C is its current reversible form.', null, 'introduced in 1996', null, []],
  ['GPU', 'tech', 'A GPU, graphics processing unit, is a chip specialized for parallel math, used for graphics and for training AI models.', null, null, null, []],
  ['RAM', 'tech', 'RAM, random-access memory, is a computer\'s fast short-term working memory; its contents are lost when power goes off.', null, null, null, []],
  ['SSD', 'tech', 'An SSD, solid-state drive, stores data on flash memory chips with no moving parts, making it much faster than a spinning hard drive.', null, null, null, []],
  ['ChatGPT', 'tech', 'ChatGPT is an AI chatbot by OpenAI built on large language models, able to converse, write and code.', 'United States', 'released in 2022', ['developed by', 'OpenAI'], []],
  ['OpenAI', 'tech', 'OpenAI is an AI research company behind ChatGPT and the GPT family of models.', 'San Francisco, California', 'founded in 2015', ['founded by', 'Sam Altman, Elon Musk, Greg Brockman, Ilya Sutskever and others'], []],
  ['SpaceX', 'tech', 'SpaceX is a rocket company known for reusable Falcon 9 boosters, Crew Dragon capsules and the Starlink satellite network.', 'Hawthorne, California', 'founded in 2002', ['founded by', 'Elon Musk'], []],
  ['NASA', 'tech', 'NASA is the United States space agency, responsible for Apollo, the Space Shuttle, Mars rovers and the Artemis program.', 'Washington, D.C.', 'founded in 1958', null, []],
  ['Bitcoin', 'tech', 'Bitcoin is the first decentralized cryptocurrency, a digital currency secured by a blockchain and proof-of-work mining, capped at 21 million coins.', null, 'launched in 2009', ['created by', 'the pseudonymous Satoshi Nakamoto'], ['btc']],
  ['Ethereum', 'tech', 'Ethereum is a blockchain platform for smart contracts and decentralized apps, with its own currency, ether.', null, 'launched in 2015', ['proposed by', 'Vitalik Buterin'], ['eth']],
  ['Blockchain', 'tech', 'A blockchain is an append-only ledger of records grouped in blocks, each linked to the previous by cryptography, so history is hard to alter.', null, null, null, []],
  ['Artificial Intelligence', 'tech', 'Artificial intelligence is the field of building systems that perform tasks associated with human intelligence, like language, vision and reasoning.', null, 'named as a field in 1956', null, ['ai']],
  ['Machine Learning', 'tech', 'Machine learning is a branch of AI where systems learn patterns from data instead of following only hand-written rules.', null, null, null, ['ml']],
  ['Virtual Reality', 'tech', 'Virtual reality immerses the user in a simulated 3D environment, usually through a headset that tracks head movement.', null, null, null, ['vr']],
  ['5G', 'tech', '5G is the fifth generation of mobile networks, offering much faster speeds and lower latency than 4G.', null, 'first launched commercially in 2019', null, []],
  // --- science -----------------------------------------------------
  ['Albert Einstein', 'science', 'Albert Einstein was a German-born physicist who developed relativity, explained the photoelectric effect, and wrote E = mc².', 'Ulm, Germany', 'born in 1879', null, ['einstein']],
  ['Isaac Newton', 'science', 'Isaac Newton was an English physicist and mathematician who formulated the laws of motion and universal gravitation and co-invented calculus.', 'Woolsthorpe, England', 'born in 1643', null, ['newton']],
  ['Charles Darwin', 'science', 'Charles Darwin was an English naturalist who proposed evolution by natural selection in On the Origin of Species.', 'Shrewsbury, England', 'born in 1809', null, ['darwin']],
  ['Marie Curie', 'science', 'Marie Curie was a Polish-French physicist and chemist who pioneered radioactivity research and won Nobel Prizes in two different sciences.', 'Warsaw, Poland', 'born in 1867', null, []],
  ['Nikola Tesla', 'science', 'Nikola Tesla was a Serbian-American inventor who championed alternating current (AC) electricity and the induction motor.', 'Smiljan, in modern-day Croatia', 'born in 1856', null, []],
  ['Thomas Edison', 'science', 'Thomas Edison was an American inventor who developed the practical light bulb, the phonograph and an early movie camera, holding over a thousand patents.', 'Milan, Ohio', 'born in 1847', null, ['edison']],
  ['Galileo Galilei', 'science', 'Galileo Galilei was an Italian astronomer who improved the telescope, observed Jupiter\'s moons, and defended the idea that Earth orbits the sun.', 'Pisa, Italy', 'born in 1564', null, ['galileo']],
  ['Leonardo da Vinci', 'science', 'Leonardo da Vinci was an Italian Renaissance polymath who painted the Mona Lisa and The Last Supper and filled notebooks with inventions and anatomy.', 'Vinci, Italy', 'born in 1452', null, ['da vinci']],
  ['Alan Turing', 'science', 'Alan Turing was an English mathematician who formalized computation, helped break the Enigma code in WWII, and proposed the Turing test.', 'London, England', 'born in 1912', null, ['turing']],
  ['Ada Lovelace', 'science', 'Ada Lovelace was an English mathematician regarded as the first computer programmer for her work on Babbage\'s Analytical Engine.', 'London, England', 'born in 1815', null, []],
  ['Stephen Hawking', 'science', 'Stephen Hawking was an English physicist who studied black holes and wrote A Brief History of Time, despite living with ALS for decades.', 'Oxford, England', 'born in 1942', null, ['hawking']],
  ['Neil Armstrong', 'science', 'Neil Armstrong was an American astronaut, the first person to walk on the Moon, on Apollo 11 in 1969.', 'Wapakoneta, Ohio', 'born in 1930', null, []],
  ['Yuri Gagarin', 'science', 'Yuri Gagarin was a Soviet cosmonaut, the first human in space, orbiting Earth aboard Vostok 1 in 1961.', 'Klushino, Russia', 'born in 1934', null, ['gagarin']],
  ['Photosynthesis', 'science', 'Photosynthesis is how plants, algae and some bacteria convert sunlight, water and carbon dioxide into glucose and oxygen.', null, null, null, []],
  ['Gravity', 'science', 'Gravity is the attraction between masses; on Earth it pulls objects down at about 9.8 m/s², and it keeps planets in orbit.', null, null, null, []],
  ['Evolution', 'science', 'Evolution is the change in inherited traits of populations over generations, driven by mutation, natural selection and drift.', null, null, null, []],
  ['DNA', 'science', 'DNA is the double-helix molecule that stores genetic instructions in sequences of four bases: A, T, C and G.', null, 'structure described in 1953', null, []],
  ['Atom', 'science', 'An atom is the smallest unit of an element, made of a nucleus of protons and neutrons surrounded by electrons.', null, null, null, []],
  ['Electron', 'science', 'An electron is a negatively charged subatomic particle; the flow of electrons is electric current.', null, 'discovered in 1897', ['discovered by', 'J.J. Thomson'], []],
  ['Black Hole', 'science', 'A black hole is a region where gravity is so strong that nothing, not even light, can escape once past its event horizon.', null, null, null, []],
  ['Mars', 'science', 'Mars is the fourth planet from the sun, a cold desert world with the tallest volcano in the solar system, Olympus Mons.', null, null, null, []],
  ['Venus', 'science', 'Venus is the second planet from the sun and the hottest planet, wrapped in thick carbon-dioxide atmosphere; it spins backwards.', null, null, null, []],
  ['Saturn', 'science', 'Saturn is the sixth planet from the sun, famous for its bright rings of ice and rock.', null, null, null, []],
  ['Jupiter', 'science', 'Jupiter is the largest planet in the solar system, a gas giant with a centuries-old storm called the Great Red Spot.', null, null, null, []],
  ['Milky Way', 'science', 'The Milky Way is the barred spiral galaxy containing our solar system, with hundreds of billions of stars.', null, null, null, []],
  ['Solar System', 'science', 'The solar system is the sun and everything bound to it by gravity: eight planets, dwarf planets, moons, asteroids and comets.', null, null, null, []],
  ['Penicillin', 'science', 'Penicillin is an antibiotic derived from Penicillium mold that revolutionized medicine by treating bacterial infections.', null, 'discovered in 1928', ['discovered by', 'Alexander Fleming'], []],
  ['Periodic Table', 'science', 'The periodic table organizes the chemical elements by atomic number into rows and columns with repeating properties.', null, 'first published in 1869', ['created by', 'Dmitri Mendeleev'], []],
  ['Vaccine', 'science', 'A vaccine trains the immune system to recognize a pathogen, so the body can fight the real infection faster.', null, null, null, ['vaccines']],
  ['Human Brain', 'science', 'The human brain contains about 86 billion neurons and controls thought, memory, emotion and the body.', null, null, null, ['brain']],
  // --- history -----------------------------------------------------
  ['George Washington', 'history', 'George Washington commanded the Continental Army in the American Revolutionary War and became the first president of the United States.', 'Westmoreland County, Virginia', 'born in 1732', null, ['washington']],
  ['Abraham Lincoln', 'history', 'Abraham Lincoln was the 16th US president, who led the Union through the Civil War and ended slavery with the Emancipation Proclamation.', 'Hodgenville, Kentucky', 'born in 1809', null, ['lincoln']],
  ['Martin Luther King Jr.', 'history', 'Martin Luther King Jr. was an American civil-rights leader known for nonviolent protest and the "I Have a Dream" speech; he won the Nobel Peace Prize in 1964.', 'Atlanta, Georgia', 'born in 1929', null, ['mlk', 'martin luther king']],
  ['Nelson Mandela', 'history', 'Nelson Mandela was a South African anti-apartheid leader who spent 27 years in prison, then became South Africa\'s first Black president.', 'Mvezo, South Africa', 'born in 1918', null, ['mandela']],
  ['Mahatma Gandhi', 'history', 'Mahatma Gandhi led India\'s nonviolent independence movement against British rule using civil disobedience and hunger strikes.', 'Porbandar, India', 'born in 1869', null, ['gandhi']],
  ['Winston Churchill', 'history', 'Winston Churchill was Britain\'s prime minister through most of World War II, famous for his speeches rallying the country.', 'Blenheim Palace, England', 'born in 1874', null, ['churchill']],
  ['Napoleon Bonaparte', 'history', 'Napoleon Bonaparte was a French general who crowned himself emperor and conquered much of Europe before his defeat at Waterloo in 1815.', 'Ajaccio, Corsica', 'born in 1769', null, ['napoleon']],
  ['Julius Caesar', 'history', 'Julius Caesar was a Roman general and dictator whose conquests expanded Rome and whose assassination in 44 BC helped end the Roman Republic.', 'Rome', 'born in 100 BC', null, ['caesar']],
  ['Cleopatra', 'history', 'Cleopatra was the last active ruler of Ptolemaic Egypt, famed for her intelligence, languages and alliances with Caesar and Mark Antony.', 'Alexandria, Egypt', 'born in 69 BC', null, []],
  ['Alexander the Great', 'history', 'Alexander the Great was king of Macedon who built an empire from Greece to India by age 30 and never lost a battle.', 'Pella, Macedon', 'born in 356 BC', null, []],
  ['Genghis Khan', 'history', 'Genghis Khan united the Mongol tribes and founded the Mongol Empire, the largest contiguous land empire in history.', 'Mongolia', 'born around 1162', null, []],
  ['Joan of Arc', 'history', 'Joan of Arc was a French peasant girl who led French forces against England in the Hundred Years\' War and was burned at the stake at 19.', 'Domrémy, France', 'born around 1412', null, []],
  ['Rosa Parks', 'history', 'Rosa Parks was an American civil-rights activist whose refusal to give up her bus seat in Montgomery in 1955 sparked a landmark boycott.', 'Tuskegee, Alabama', 'born in 1913', null, []],
  ['Harriet Tubman', 'history', 'Harriet Tubman escaped slavery and then led many others to freedom via the Underground Railroad, later serving the Union in the Civil War.', 'Dorchester County, Maryland', 'born around 1822', null, []],
  ['World War I', 'history', 'World War I was a global war from 1914 to 1918, triggered by the assassination of Archduke Franz Ferdinand, fought largely in trenches.', 'Europe', 'began in 1914', null, ['ww1', 'first world war']],
  ['World War II', 'history', 'World War II was a global war from 1939 to 1945 between the Axis and the Allies, ending with Germany\'s and Japan\'s surrender.', null, 'began in 1939', null, ['ww2', 'second world war']],
  ['Cold War', 'history', 'The Cold War was the decades-long rivalry between the United States and the Soviet Union after WWII, fought through proxies, arms races and the space race.', null, 'ran roughly from 1947 to 1991', null, []],
  ['Roman Empire', 'history', 'The Roman Empire dominated the Mediterranean world for centuries; its western half fell in 476 AD while the east continued as Byzantium.', 'Rome', 'began in 27 BC', null, []],
  ['Ancient Egypt', 'history', 'Ancient Egypt was a civilization along the Nile lasting some 3,000 years, known for pharaohs, pyramids and hieroglyphs.', 'Nile Valley', null, null, []],
  ['Renaissance', 'history', 'The Renaissance was a European cultural rebirth of art, science and learning, roughly from the 14th to 17th centuries, starting in Italian city-states.', 'Italy', null, null, []],
  ['Industrial Revolution', 'history', 'The Industrial Revolution was the shift from hand production to machine manufacturing, beginning in Britain in the late 1700s with steam power and factories.', 'Britain', 'began in the late 18th century', null, []],
  ['French Revolution', 'history', 'The French Revolution overthrew the monarchy beginning in 1789, proclaiming liberty, equality and fraternity, and reshaped France and Europe.', 'France', 'began in 1789', null, []],
  ['American Revolution', 'history', 'The American Revolution was the war by which the thirteen colonies won independence from Britain, declared in 1776.', 'British America', 'began in 1775', null, []],
  ['Apollo 11', 'history', 'Apollo 11 was the NASA mission that first landed humans on the Moon on July 20, 1969, with Neil Armstrong and Buzz Aldrin walking on the surface.', 'United States', 'launched in 1969', ['operated by', 'NASA'], []],
  ['Great Depression', 'history', 'The Great Depression was a severe worldwide economic downturn of the 1930s, triggered by the 1929 US stock-market crash.', null, 'began in 1929', null, []],
  ['Ottoman Empire', 'history', 'The Ottoman Empire was a Turkish empire spanning Europe, Asia and Africa for over 600 years, ending after World War I.', 'Anatolia', 'founded around 1299', ['founded by', 'Osman I'], []],
  // --- geography ---------------------------------------------------
  ['Sahara', 'geography', 'The Sahara is the largest hot desert in the world, covering most of North Africa.', 'North Africa', null, null, ['sahara desert']],
  ['Amazon Rainforest', 'geography', 'The Amazon rainforest is the largest tropical rainforest on Earth, mostly in Brazil, and home to an enormous share of the world\'s species.', 'South America', null, null, ['amazon']],
  ['Amazon River', 'geography', 'The Amazon River in South America carries more water than any other river, discharging into the Atlantic Ocean.', 'South America', null, null, []],
  ['Nile', 'geography', 'The Nile flows north through northeastern Africa into the Mediterranean Sea and is generally considered the longest river in the world.', 'Northeastern Africa', null, null, ['nile river']],
  ['Mount Everest', 'geography', 'Mount Everest, in the Himalayas on the Nepal–China border, is the highest mountain above sea level at 8,849 meters.', 'Himalayas, Nepal–China border', null, null, ['everest']],
  ['Himalayas', 'geography', 'The Himalayas are a mountain range in Asia containing Everest and most of the world\'s highest peaks, formed by India colliding with Asia.', 'Asia', null, null, []],
  ['Andes', 'geography', 'The Andes are the longest continental mountain range in the world, running down the western edge of South America.', 'South America', null, null, []],
  ['Alps', 'geography', 'The Alps are a major mountain range across central Europe, home to Mont Blanc, skiing resorts and countries like Switzerland and Austria.', 'Europe', null, null, []],
  ['Pacific Ocean', 'geography', 'The Pacific Ocean is the largest and deepest ocean, covering about a third of Earth\'s surface between Asia, Australia and the Americas.', null, null, null, []],
  ['Atlantic Ocean', 'geography', 'The Atlantic Ocean separates the Americas from Europe and Africa and contains the Mid-Atlantic Ridge.', null, null, null, []],
  ['Indian Ocean', 'geography', 'The Indian Ocean lies between Africa, Asia and Australia and is the warmest of the world\'s oceans.', null, null, null, []],
  ['Mediterranean Sea', 'geography', 'The Mediterranean Sea sits between Europe, Africa and Asia and connects to the Atlantic through the Strait of Gibraltar.', null, null, null, []],
  ['Great Barrier Reef', 'geography', 'The Great Barrier Reef off Australia\'s Queensland coast is the largest coral reef system in the world, visible from space.', 'Queensland, Australia', null, null, []],
  ['Grand Canyon', 'geography', 'The Grand Canyon in Arizona is a 446-kilometer-long gorge carved by the Colorado River, over a mile deep in places.', 'Arizona, United States', null, null, []],
  ['Niagara Falls', 'geography', 'Niagara Falls is a group of waterfalls on the border between Ontario, Canada and New York, USA, famous for its huge water flow.', 'Canada–United States border', null, null, []],
  ['Lake Superior', 'geography', 'Lake Superior, between Canada and the United States, is the largest freshwater lake in the world by surface area.', 'Canada–United States border', null, null, []],
  ['Caspian Sea', 'geography', 'The Caspian Sea, between Europe and Asia, is the largest inland body of water in the world.', 'between Europe and Asia', null, null, []],
  ['Siberia', 'geography', 'Siberia is the vast, sparsely populated region of Russia east of the Ural Mountains, known for extreme winter cold.', 'Russia', null, null, []],
  ['Antarctica', 'geography', 'Antarctica is the southernmost continent, covered almost entirely by ice; it is technically the world\'s largest desert.', 'South Pole', null, null, []],
  ['Equator', 'geography', 'The equator is the imaginary line around Earth\'s middle, at 0 degrees latitude, dividing the northern and southern hemispheres.', null, null, null, []],
  ['Prime Meridian', 'geography', 'The prime meridian is the 0-degree longitude line running through Greenwich, London, from which other longitudes are measured.', 'Greenwich, London', null, null, []],
  ['Ring of Fire', 'geography', 'The Ring of Fire is the horseshoe-shaped zone around the Pacific Ocean with most of Earth\'s volcanoes and earthquakes.', 'around the Pacific Ocean', null, null, []],
  ['Panama Canal', 'geography', 'The Panama Canal is a waterway through Panama connecting the Atlantic and Pacific oceans, saving ships the trip around South America.', 'Panama', 'opened in 1914', null, []],
  ['Suez Canal', 'geography', 'The Suez Canal in Egypt connects the Mediterranean Sea to the Red Sea, giving ships a shortcut between Europe and Asia.', 'Egypt', 'opened in 1869', null, []],
  ['Mount Kilimanjaro', 'geography', 'Mount Kilimanjaro in Tanzania is Africa\'s highest mountain and the tallest free-standing mountain in the world.', 'Tanzania', null, null, ['kilimanjaro']],
  ['Mount Fuji', 'geography', 'Mount Fuji is Japan\'s tallest mountain, a sacred, nearly perfectly conical volcano southwest of Tokyo.', 'Honshu, Japan', null, null, ['fuji']],
  ['Mississippi River', 'geography', 'The Mississippi River flows from Minnesota to the Gulf of Mexico and is one of the great river systems of North America.', 'United States', null, null, []],
  ['Danube', 'geography', 'The Danube is Europe\'s second-longest river, flowing through ten countries from Germany to the Black Sea.', 'Europe', null, null, ['danube river']],
  ['Yangtze', 'geography', 'The Yangtze is the longest river in Asia, flowing across China to the East China Sea near Shanghai.', 'China', null, null, ['yangtze river']],
  ['Ganges', 'geography', 'The Ganges is a major river of India and Bangladesh, sacred in Hinduism and vital to hundreds of millions of people.', 'India and Bangladesh', null, null, ['ganges river']],
]);

export const KNOWLEDGE_ENTITIES = Object.freeze(ROWS.map(
  ([name, category, fact, from, year, creator, aliases]) => Object.freeze({
    name, category, fact, from, year,
    creator: creator ? { role: creator[0], who: creator[1] } : null,
    aliases: Object.freeze([...(aliases ?? [])])
  })));

const ENTITY_BY_KEY = new Map();
for (const e of KNOWLEDGE_ENTITIES) {
  ENTITY_BY_KEY.set(e.name.toLowerCase(), e);
  for (const a of e.aliases) ENTITY_BY_KEY.set(a.toLowerCase(), e);
}
// Longest key first so "mount everest" beats "everest", "gta v" beats "gta".
const ENTITY_KEYS = [...ENTITY_BY_KEY.keys()]
  .sort((a, b) => b.length - a.length);

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function findKnowledgeEntity(norm) {
  for (const key of ENTITY_KEYS) {
    if (new RegExp(`\\b${escRe(key)}\\b`).test(norm)) {
      return ENTITY_BY_KEY.get(key);
    }
  }
  return null;
}

// ------------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------------
const normText = (text) => String(text ?? '')
  .toLowerCase()
  .replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ')
  .trim();

const stripPunct = (s) => s.replace(/[?.!]+$/g, '').trim();

const fmt = (n) => {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n * 1e6) / 1e6;
  return Number.isInteger(r) ? String(r) : String(r);
};
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const hit = (answer, kind, confidence = 0.95) => ({ answer, confidence, kind });

// ------------------------------------------------------------------
// Extra fact QA — patterns discourse.js does not cover (no capitals,
// currencies, symbols, superlatives it already answers, etc.).
// [regex on normalized text, answer]
// ------------------------------------------------------------------
const FACT_QA = [
  [/\bhow many players\b.*\b(soccer|football) team\b|\bplayers on (a|the) (soccer|football) team\b/, 'A soccer team fields 11 players at a time.'],
  [/\bhow many players\b.*\bbasketball team\b/, 'A basketball team has 5 players on the court at a time.'],
  [/\bhow many players\b.*\bbaseball team\b/, 'A baseball team fields 9 players at a time.'],
  [/\bhow many players\b.*\bvolleyball team\b/, 'A volleyball team has 6 players on the court at a time.'],
  [/\bhow many squares\b.*\bchess ?board\b|\bsquares on a chess/, 'A chessboard has 64 squares (8 × 8).'],
  [/\bhow many keys\b.*\bpiano\b/, 'A standard piano has 88 keys.'],
  [/\bhow many strings\b.*\b(guitar|standard guitar)\b/, 'A standard guitar has 6 strings.'],
  [/\bhow many states\b.*\b(united states|usa|america|us)\b|\bhow many us states\b/, 'The United States has 50 states.'],
  [/\bhow many rings\b.*\bolympic\b|\bolympic rings\b/, 'The Olympic flag has 5 rings.'],
  [/\bhow many legs\b.*\bspider\b/, 'Spiders have 8 legs.'],
  [/\bhow many legs\b.*\binsect\b/, 'Insects have 6 legs.'],
  [/\bhow many hearts\b.*\boctopus\b/, 'An octopus has 3 hearts.'],
  [/\bhow many arms\b.*\boctopus\b/, 'An octopus has 8 arms.'],
  [/\bhow many (faces|sides)\b.*\bcube\b/, 'A cube has 6 faces.'],
  [/\bhow many minutes\b.*\b(soccer|football) (match|game)\b/, 'A standard soccer match is 90 minutes of regulation time, in two 45-minute halves.'],
  [/\bhow many holes\b.*\bgolf\b/, 'A standard round of golf is 18 holes.'],
  [/\bhow many cards\b.*\bdeck\b/, 'A standard deck has 52 cards, not counting jokers.'],
  [/\bhow many (letters|characters)\b.*\b(japanese|hiragana)\b/, 'Japanese hiragana has 46 basic characters.'],
  [/\bhow many bones\b.*\b(baby|newborn)\b/, 'Babies are born with about 300 bones, many of which fuse as they grow.'],
  [/\bwho was the first (person|man|human) in space\b|\bfirst (person|man|human) in space\b/, 'Yuri Gagarin of the Soviet Union was the first human in space, on April 12, 1961.'],
  [/\bfirst woman in space\b/, 'Valentina Tereshkova of the Soviet Union was the first woman in space, in 1963.'],
  [/\bwho invented the world wide web\b|\bwho invented the web\b/, 'Tim Berners-Lee invented the World Wide Web at CERN in 1989.'],
  [/\bwho invented the internet\b/, 'The Internet grew out of ARPANET; Vint Cerf and Bob Kahn designed its core TCP/IP protocols.'],
  [/\bwho discovered penicillin\b/, 'Alexander Fleming discovered penicillin in 1928.'],
  [/\bwho (created|made|invented) the periodic table\b/, 'Dmitri Mendeleev published the first widely recognized periodic table in 1869.'],
  [/\bwho wrote (the )?(great gatsby)\b/, 'F. Scott Fitzgerald wrote The Great Gatsby (1925).'],
  [/\bwho wrote (to kill a mockingbird)\b/, 'Harper Lee wrote To Kill a Mockingbird (1960).'],
  [/\bwho wrote (1984|nineteen eighty[- ]four)\b/, 'George Orwell wrote 1984, published in 1949.'],
  [/\bwho wrote (pride and prejudice)\b/, 'Jane Austen wrote Pride and Prejudice (1813).'],
  [/\bwho wrote (the )?(lord of the rings|hobbit)\b/, 'J.R.R. Tolkien wrote The Hobbit and The Lord of the Rings.'],
  [/\bwho wrote (moby[- ]dick)\b/, 'Herman Melville wrote Moby-Dick (1851).'],
  [/\bwho painted (the )?(starry night)\b/, 'Vincent van Gogh painted The Starry Night in 1889.'],
  [/\bwho painted (the )?(scream)\b/, 'Edvard Munch painted The Scream (1893).'],
  [/\bwho (directed|made) (the )?(godfather)\b/, 'Francis Ford Coppola directed The Godfather (1972).'],
  [/\bwho (directed|made) (titanic|avatar)\b/, 'James Cameron directed both Titanic (1997) and Avatar (2009).'],
  [/\bwho founded (nike)\b/, 'Nike was founded by Bill Bowerman and Phil Knight.'],
  [/\bwho founded (apple)\b/, 'Apple was founded by Steve Jobs, Steve Wozniak and Ronald Wayne.'],
  [/\bwho founded (microsoft)\b/, 'Microsoft was founded by Bill Gates and Paul Allen.'],
  [/\bwho founded (amazon)\b/, 'Amazon was founded by Jeff Bezos.'],
  [/\bwho founded (spacex|tesla)\b/, 'SpaceX was founded by Elon Musk; Tesla was founded by Martin Eberhard and Marc Tarpenning, with Musk joining soon after as an early investor.'],
  [/\bwhen did world war (2|ii|two) (start|begin)\b/, 'World War II began in 1939, when Germany invaded Poland.'],
  [/\bwhen did world war (1|i|one) (start|begin)\b/, 'World War I began in 1914, after the assassination of Archduke Franz Ferdinand.'],
  [/\bwhat year did (the )?(united states|america|usa) (gain|declare|get) independence\b|\bwhen did america (gain|declare|get) independence\b/, 'The United States declared independence in 1776.'],
  [/\bwhen did the french revolution (start|begin)\b|\bwhat year was the french revolution\b/, 'The French Revolution began in 1789.'],
  [/\bwhen did the roman empire fall\b|\bwhat year did (the )?(western )?roman empire fall\b/, 'The Western Roman Empire fell in 476 AD.'],
  [/\bwhen was the printing press invented\b|\bwho invented the printing press\b/, 'Johannes Gutenberg developed the movable-type printing press in Europe around 1440.'],
  [/\bwhat year did (humans|man|people) (first )?(land|walk) on the moon\b/, 'Humans first landed on the Moon in 1969, on Apollo 11.'],
  [/\bwhen did the cold war (start|begin|end)\b/, 'The Cold War ran roughly from 1947 until the Soviet Union dissolved in 1991.'],
  [/\bwhen was (the )?(internet|world wide web) invented\b/, 'The World Wide Web was invented in 1989; the Internet\'s roots go back to ARPANET in 1969.'],
  [/\bwhere is the sahara\b/, 'The Sahara desert covers most of North Africa.'],
  [/\bwhere is the amazon rainforest\b/, 'The Amazon rainforest is in South America, mostly in Brazil.'],
  [/\bwhere is the great barrier reef\b/, 'The Great Barrier Reef is off the coast of Queensland, Australia.'],
  [/\bwhere is mount kilimanjaro\b/, 'Mount Kilimanjaro is in Tanzania, in East Africa.'],
  [/\bwhere is mount fuji\b/, 'Mount Fuji is on Honshu island in Japan, southwest of Tokyo.'],
  [/\bwhere is the grand canyon\b/, 'The Grand Canyon is in Arizona, in the southwestern United States.'],
  [/\bwhere is the (eiffel tower)\b/, 'The Eiffel Tower is in Paris, France.'],
  [/\bwhere is the (statue of liberty)\b/, 'The Statue of Liberty is on Liberty Island in New York Harbor.'],
  [/\bwhere is the (great wall)\b/, 'The Great Wall runs across northern China.'],
  [/\bwhere is (big ben)\b/, 'Big Ben is the nickname of the Great Bell of the clock tower at the Palace of Westminster in London.'],
  [/\bwhat is the longest bone\b/, 'The femur (thigh bone) is the longest bone in the human body.'],
  [/\bwhat is the largest (organ|internal organ)\b/, 'The skin is the largest organ; the liver is the largest internal organ.'],
  [/\bwhat is the hardest (natural )?(substance|material|mineral)\b/, 'Diamond is the hardest naturally occurring substance.'],
  [/\bwhat is the most (common|abundant) gas\b.*\batmosphere\b/, 'Nitrogen makes up about 78% of Earth\'s atmosphere.'],
  [/\bwhat is the (main|primary) language of brazil\b|\bwhat language (do they|is) speak in brazil\b|\bwhat language is spoken in brazil\b/, 'Portuguese is the official and main language of Brazil.'],
  [/\bwhat language is spoken in (mexico|spain)\b/, 'Spanish is the main language of both Mexico and Spain.'],
  [/\bwhat language is spoken in egypt\b/, 'Arabic (Egyptian Arabic) is the main language of Egypt.'],
  [/\bhow many days (are )?(in|does) (january|march|may|july|august|october|december)\b/, 'That month has 31 days.'],
  [/\bhow many days (are )?(in|does) (april|june|september|november)\b/, 'That month has 30 days.'],
  [/\bhow many days (are )?(in|does) february\b/, 'February has 28 days, or 29 in a leap year.'],
];

function factQaAnswer(norm) {
  for (const [re, answer] of FACT_QA) {
    if (re.test(norm)) return hit(answer, 'fact', 0.95);
  }
  return null;
}

// ------------------------------------------------------------------
// Entity QA: who/what is X, where is X from, when was X …,
// who created/made/developed/wrote/founded/directed X, tell me about X
// ------------------------------------------------------------------
function entityAnswer(norm) {
  const bare = stripPunct(norm);
  const isQuestion = /^(who|what|when|where|how|tell me|give me|describe)\b/.test(bare)
    || /\b(who|what|when|where) (is|was|are|were|did|does|do)\b/.test(bare);
  if (!isQuestion) return null;
  const e = findKnowledgeEntity(bare);
  if (!e) return null;
  // "what is the future / an apple" — common-word senses, not the entity.
  if (/\bthe future\b/.test(bare) && e.name === 'Future') return null;
  if (/\ban apple\b/.test(bare) && e.name === 'Apple') return null;
  if (/\b(a|the) queen\b/.test(bare) && e.name === 'Queen'
      && !/\b(band|bohemian|freddie)\b/.test(bare)) return null;

  if (/\bwho (created|made|developed|wrote|founded|directed|invented|designed|built|started)\b/.test(bare)) {
    if (!e.creator) return null; // honest: relation not stored
    return hit(`${e.name} was ${e.creator.role} ${e.creator.who}.`, 'entity');
  }
  if (/\bwhere\b.*\b(from|born|based|located|headquartered|live|lives)\b/.test(bare)
      || /\bwhere (is|was) (the )?[a-z ]+$/.test(bare)) {
    if (!e.from) return null;
    const verb = e.category === 'geography' ? 'is in' : 'is from';
    return hit(`${e.name} ${verb} ${e.from}.`, 'entity');
  }
  if (/\bhow old (is|was)\b/.test(bare)) {
    const m = e.year?.match(/born in (\d{4})/);
    if (!m) return null;
    const born = Number(m[1]);
    const now = new Date().getFullYear();
    return hit(`${e.name} was born in ${born}, so they turn ${now - born} in ${now}.`, 'entity');
  }
  if (/\b(when|what year)\b/.test(bare)) {
    if (!e.year) return null;
    return hit(`${e.name} was ${e.year}.`, 'entity');
  }
  if (/^(tell me|give me|describe)\b/.test(bare) || /\b(facts?|info|information) (about|on)\b/.test(bare)) {
    let extra = '';
    if (e.from) extra += ` From: ${e.from}.`;
    if (e.year) extra += ` ${e.year[0].toUpperCase()}${e.year.slice(1)}.`;
    if (e.creator) extra += ` ${e.creator.role[0].toUpperCase()}${e.creator.role.slice(1)} ${e.creator.who}.`;
    return hit(`${e.fact}${extra}`, 'entity');
  }
  if (/^(who|what) (is|was|are|were)\b/.test(bare)
      || /\b(who|what) (is|was) (the )?[a-z]/.test(bare)) {
    return hit(e.fact, 'entity');
  }
  return null;
}

// ------------------------------------------------------------------
// Math word problems (multi-step). Numbers may be digits or words.
// ------------------------------------------------------------------
const NUM_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};

function wordsToNumbers(s) {
  const tokens = s.split(' ');
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const clean = tokens[i].replace(/[^a-z-]/g, '');
    const parts = clean.split('-');
    const isNum = (w) => w in NUM_WORDS || w === 'hundred' || w === 'thousand';
    if (parts.every(isNum) && clean) {
      // Consume a run of number words: "two hundred fifty" -> 250.
      let value = 0; let current = 0; let consumed = false;
      while (i < tokens.length) {
        const w = tokens[i].replace(/[^a-z-]/g, '');
        const sub = w.split('-');
        if (!sub.every(isNum) || !w) break;
        for (const p of sub) {
          if (p === 'hundred') current = (current || 1) * 100;
          else if (p === 'thousand') { value += (current || 1) * 1000; current = 0; }
          else current += NUM_WORDS[p];
        }
        consumed = true;
        i++;
        // "and" inside a number ("one hundred and five")
        if (tokens[i] === 'and' && tokens[i + 1]
            && tokens[i + 1].replace(/[^a-z-]/g, '').split('-').every(isNum)) i++;
      }
      if (consumed) { out.push(String(value + current)); continue; }
    }
    out.push(tokens[i]);
    i++;
  }
  return out.join(' ');
}

const N = String.raw`(\d+(?:\.\d+)?)`;
const gcd = (a, b) => (b === 0 ? Math.abs(a) : gcd(b, a % b));
function fracStr(n, d) {
  if (d === 0) return null;
  if (d < 0) { n = -n; d = -d; }
  const g = gcd(n, d) || 1;
  n /= g; d /= g;
  return d === 1 ? String(n) : `${n}/${d}`;
}

function mathAnswer(rawNorm) {
  let s = stripPunct(rawNorm)
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/\bdollars?\b/g, '')
    .replace(/percent/g, '%')
    .replace(/\bper cent\b/g, '%');
  s = wordsToNumbers(s).replace(/\s+/g, ' ');
  if (!/\d/.test(s)) return null;
  let m;

  // --- discount / tax / tip (multi-step) ---------------------------
  const priceM = s.match(new RegExp(
    String.raw`(?:costs?|price(?:d)?(?: is| of)?|is|was|bill(?: is| of)?|total(?: is| of)?|item)\s*\$?\s*${N}`));
  const offM = s.match(new RegExp(String.raw`${N}\s*%\s*(?:off|discount)`))
    || s.match(new RegExp(String.raw`discount(?:ed)?(?: of)?\s*${N}\s*%`));
  const taxM = s.match(new RegExp(String.raw`${N}\s*%\s*(?:sales\s*)?tax`))
    || s.match(new RegExp(String.raw`tax(?: of)?\s*${N}\s*%`));
  const tipM = s.match(new RegExp(String.raw`${N}\s*%\s*tip`))
    || s.match(new RegExp(String.raw`tip(?: of)?\s*${N}\s*%`));
  const splitM = s.match(/(?:split|shared?|divided?)(?: equally)?(?: between| among| by)?\s*(\d+)\s*(?:people|persons|friends|ways)?/);
  if (priceM && (offM || taxM || tipM)) {
    const price = Number(priceM[1]);
    let total = price;
    const steps = [`start ${money(price)}`];
    if (offM) {
      const off = Number(offM[1]);
      total *= (1 - off / 100);
      steps.push(`${fmt(off)}% off → ${money(total)}`);
    }
    if (taxM) {
      const tax = Number(taxM[1]);
      total *= (1 + tax / 100);
      steps.push(`plus ${fmt(tax)}% tax → ${money(total)}`);
    }
    if (tipM) {
      const tip = Number(tipM[1]);
      total *= (1 + tip / 100);
      steps.push(`plus ${fmt(tip)}% tip → ${money(total)}`);
    }
    if (splitM && Number(splitM[1]) > 1) {
      const each = total / Number(splitM[1]);
      return hit(`${steps.join(', ')}. Split ${splitM[1]} ways: ${money(each)} each.`, 'math', 0.98);
    }
    return hit(`${steps.join(', ')}. Total: ${money(total)}.`, 'math', 0.98);
  }

  // --- percentages ---------------------------------------------------
  m = s.match(new RegExp(String.raw`what is ${N}\s*% of ${N}`))
    || s.match(new RegExp(String.raw`${N}\s*% of ${N}(?: is|\?|$)`));
  if (m) {
    const [p, base] = [Number(m[1]), Number(m[2])];
    return hit(`${fmt(p)}% of ${fmt(base)} = ${fmt(base * p / 100)}.`, 'math', 0.99);
  }
  m = s.match(new RegExp(String.raw`${N} is what (?:%|percent) of ${N}`))
    || s.match(new RegExp(String.raw`what (?:%|percent) of ${N} is ${N}`));
  if (m) {
    // First form: part, whole. Second form: whole, part.
    const second = /^what (?:%|percent) of/.test(s);
    const part = Number(second ? m[2] : m[1]);
    const whole = Number(second ? m[1] : m[2]);
    if (whole === 0) return null;
    return hit(`${fmt(part)} is ${fmt(part / whole * 100)}% of ${fmt(whole)}.`, 'math', 0.99);
  }
  m = s.match(new RegExp(String.raw`(?:increase|raise|grow) ${N} by ${N}\s*%`));
  if (m) {
    const [base, p] = [Number(m[1]), Number(m[2])];
    return hit(`${fmt(base)} increased by ${fmt(p)}% = ${fmt(base * (1 + p / 100))}.`, 'math', 0.99);
  }
  m = s.match(new RegExp(String.raw`(?:decrease|reduce|lower) ${N} by ${N}\s*%`));
  if (m) {
    const [base, p] = [Number(m[1]), Number(m[2])];
    return hit(`${fmt(base)} decreased by ${fmt(p)}% = ${fmt(base * (1 - p / 100))}.`, 'math', 0.99);
  }
  m = s.match(new RegExp(
    String.raw`(?:(?:%|percent(?:age)?) (?:increase|change|decrease)|how much.*in (?:%|percent)).*?from ${N} to ${N}`))
    || s.match(new RegExp(String.raw`from ${N} to ${N}.*(?:%|percent)`));
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0) return null;
    const change = (b - a) / a * 100;
    const word = change >= 0 ? 'increase' : 'decrease';
    return hit(`From ${fmt(a)} to ${fmt(b)} is a ${fmt(Math.abs(change))}% ${word}.`, 'math', 0.99);
  }
  // Simple / compound interest
  m = s.match(new RegExp(
    String.raw`\$?${N}.*?(?:at|with) ${N}\s*%.*?(?:for|over) ${N} years?`));
  if (m && /interest|invest|savings|deposit/.test(s)) {
    const [principal, rate, years] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (/compound/.test(s)) {
      const total = principal * Math.pow(1 + rate / 100, years);
      return hit(`${money(principal)} at ${fmt(rate)}% compound interest for ${fmt(years)} years = ${money(total)} (interest ${money(total - principal)}).`, 'math', 0.98);
    }
    const interest = principal * rate / 100 * years;
    return hit(`Simple interest: ${money(principal)} × ${fmt(rate)}% × ${fmt(years)} years = ${money(interest)} interest, ${money(principal + interest)} total.`, 'math', 0.98);
  }

  // --- ages ----------------------------------------------------------
  m = s.match(/sum of (?:their )?ages is (\d+(?:\.\d+)?).*?(\d+(?:\.\d+)?) years? older/);
  if (m) {
    const [sum, diff] = [Number(m[1]), Number(m[2])];
    const older = (sum + diff) / 2;
    return hit(`Older: (${fmt(sum)} + ${fmt(diff)}) ÷ 2 = ${fmt(older)}. Younger: ${fmt(sum - older)}.`, 'math', 0.98);
  }
  m = s.match(/(\d+(?:\.\d+)?) times as old as.*?sum of (?:their )?ages is (\d+(?:\.\d+)?)/)
    || s.match(/sum of (?:their )?ages is (\d+(?:\.\d+)?).*?(\d+(?:\.\d+)?) times as old/);
  if (m) {
    const timesFirst = /times as old as.*?sum/.test(s);
    const k = Number(timesFirst ? m[1] : m[2]);
    const sum = Number(timesFirst ? m[2] : m[1]);
    const younger = sum / (k + 1);
    return hit(`Younger: ${fmt(sum)} ÷ ${fmt(k + 1)} = ${fmt(younger)}. Older: ${fmt(younger * k)}.`, 'math', 0.98);
  }
  m = s.match(/([a-z]+) is (\d+(?:\.\d+)?) times as old as ([a-z]+)\.?\s*(?:\3 is (\d+(?:\.\d+)?)|\1 is (\d+(?:\.\d+)?))/);
  if (m) {
    const k = Number(m[2]);
    if (m[4]) return hit(`${cap(m[1])} is ${fmt(k)} × ${fmt(Number(m[4]))} = ${fmt(k * Number(m[4]))} years old.`, 'math', 0.98);
    if (m[5] && k !== 0) return hit(`${cap(m[3])} is ${fmt(Number(m[5]))} ÷ ${fmt(k)} = ${fmt(Number(m[5]) / k)} years old.`, 'math', 0.98);
  }
  m = s.match(/([a-z]+) is (\d+(?:\.\d+)?) years? (older|younger) than ([a-z]+)\.?\s*\4 is (\d+(?:\.\d+)?)/);
  if (m) {
    const delta = Number(m[2]) * (m[3] === 'older' ? 1 : -1);
    return hit(`${cap(m[1])} is ${fmt(Number(m[5]))} ${delta >= 0 ? '+' : '−'} ${fmt(Math.abs(delta))} = ${fmt(Number(m[5]) + delta)} years old.`, 'math', 0.98);
  }
  m = s.match(/([a-z]+) is (\d+(?:\.\d+)?)(?: years? old)?\.?\s*(?:how old (?:will|would) (?:he|she|they|\1) be )?in (\d+(?:\.\d+)?) years?/)
    || s.match(/if ([a-z]+) is (\d+(?:\.\d+)?)(?: years? old)?,? how old .*?in (\d+(?:\.\d+)?) years?/);
  if (m) {
    return hit(`In ${fmt(Number(m[3]))} years: ${fmt(Number(m[2]))} + ${fmt(Number(m[3]))} = ${fmt(Number(m[2]) + Number(m[3]))} years old.`, 'math', 0.98);
  }
  m = s.match(/([a-z]+) is (\d+(?:\.\d+)?)(?: years? old)?\.?\s*how old was (?:he|she|they|\1) (\d+(?:\.\d+)?) years? ago/);
  if (m) {
    return hit(`${fmt(Number(m[3]))} years ago: ${fmt(Number(m[2]))} − ${fmt(Number(m[3]))} = ${fmt(Number(m[2]) - Number(m[3]))} years old.`, 'math', 0.98);
  }

  // --- trains / meeting / catching up --------------------------------
  const speeds = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(?:mph|km\/h|kmh|miles per hour|kilometers per hour|kph)/g)]
    .map((x) => Number(x[1]));
  const distM = s.match(new RegExp(String.raw`(?:apart|distance of|are|is|travels?|cover)\s*${N}\s*(?:miles|km|kilometers)`))
    || s.match(new RegExp(String.raw`${N}\s*(?:miles|km|kilometers) apart`));
  if (speeds.length >= 2 && distM && /(toward|towards|meet|each other|opposite)/.test(s)
      && /(when|how long|meet)/.test(s) && !/how far apart/.test(s)) {
    const d = Number(distM[1]);
    const closing = speeds[0] + speeds[1];
    if (closing > 0) {
      const t = d / closing;
      return hit(`Closing speed ${fmt(speeds[0])} + ${fmt(speeds[1])} = ${fmt(closing)} per hour. Time to meet: ${fmt(d)} ÷ ${fmt(closing)} = ${fmt(t)} hours${t < 1 ? ` (${fmt(t * 60)} minutes)` : ''}.`, 'math', 0.98);
    }
  }
  if (speeds.length >= 2 && distM && /(catch|same direction|behind|chase)/.test(s)) {
    const d = Number(distM[1]);
    const gain = Math.abs(speeds[0] - speeds[1]);
    if (gain === 0) return hit('At the same speed, the gap never closes — it never catches up.', 'math', 0.95);
    return hit(`Speed difference ${fmt(gain)} per hour. Catch-up time: ${fmt(d)} ÷ ${fmt(gain)} = ${fmt(d / gain)} hours.`, 'math', 0.98);
  }
  m = s.match(/opposite directions.*?after (\d+(?:\.\d+)?) hours?/);
  if (m && speeds.length >= 2) {
    const t = Number(m[1]);
    return hit(`Moving apart at ${fmt(speeds[0])} + ${fmt(speeds[1])} = ${fmt(speeds[0] + speeds[1])} per hour. After ${fmt(t)} hours: ${fmt((speeds[0] + speeds[1]) * t)} apart.`, 'math', 0.98);
  }

  // --- rates ---------------------------------------------------------
  m = s.match(/can (?:do|finish|complete|paint|build|fill).*?in (\d+(?:\.\d+)?) hours?.*?in (\d+(?:\.\d+)?) hours?.*?(?:together|both)/)
    || s.match(/takes (\d+(?:\.\d+)?) hours?.*?takes (\d+(?:\.\d+)?) hours?.*?(?:together|both|working together)/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a > 0 && b > 0) {
      const t = (a * b) / (a + b);
      return hit(`Combined rate 1/${fmt(a)} + 1/${fmt(b)} per hour. Together: ${fmt(t)} hours (${fmt(t * 60)} minutes).`, 'math', 0.98);
    }
  }
  m = s.match(new RegExp(
    String.raw`(?:travels?|drives?|runs?|goes|covers?|walks?|rides?) ${N}\s*(miles|km|kilometers) in ${N}\s*(hours?|minutes?)`));
  if (m && /(speed|how fast|per hour|mph|km\/h|rate)/.test(s)) {
    const d = Number(m[1]);
    const hours = m[4].startsWith('minute') ? Number(m[3]) / 60 : Number(m[3]);
    if (hours > 0) return hit(`Speed = ${fmt(d)} ÷ ${fmt(hours)} = ${fmt(d / hours)} ${m[2] === 'miles' ? 'mph' : 'km/h'}.`, 'math', 0.98);
  }
  m = s.match(new RegExp(
    String.raw`(?:at|going) ${N}\s*(?:mph|km\/h|kmh|kph|miles per hour|kilometers per hour).*?(?:for) ${N}\s*hours?`));
  if (m && /(how far|distance|travel)/.test(s)) {
    return hit(`Distance = ${fmt(Number(m[1]))} × ${fmt(Number(m[2]))} = ${fmt(Number(m[1]) * Number(m[2]))}.`, 'math', 0.98);
  }
  m = s.match(new RegExp(
    String.raw`how long.*?(?:travel|drive|go|cover) ${N}\s*(?:miles|km|kilometers).*?at ${N}\s*(?:mph|km\/h|kmh|kph)`));
  if (m && Number(m[2]) > 0) {
    return hit(`Time = ${fmt(Number(m[1]))} ÷ ${fmt(Number(m[2]))} = ${fmt(Number(m[1]) / Number(m[2]))} hours.`, 'math', 0.98);
  }
  // Average speed there-and-back
  m = s.match(/average speed/);
  if (m && speeds.length >= 2 && /(back|return|round trip|there and back)/.test(s)) {
    const [a, b] = speeds;
    return hit(`Round-trip average speed = 2 × ${fmt(a)} × ${fmt(b)} ÷ (${fmt(a)} + ${fmt(b)}) = ${fmt(2 * a * b / (a + b))} per hour (not the plain average, because more time is spent at the slower speed).`, 'math', 0.98);
  }

  // --- averages ------------------------------------------------------
  m = s.match(/(?:average|mean) of ([\d\s.,and]+)$/)
    || s.match(/(?:average|mean) of ([\d\s.,and]+?)(?:\?|$)/);
  if (m) {
    const list = m[1].match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    if (list.length >= 2) {
      const avg = list.reduce((a, b) => a + b, 0) / list.length;
      return hit(`(${list.map(fmt).join(' + ')}) ÷ ${list.length} = ${fmt(avg)}.`, 'math', 0.99);
    }
  }
  m = s.match(/scored? ([\d\s.,and]+?)(?:on|in).*?(?:what|need).*?(?:score|grade).*?average (?:of )?(\d+(?:\.\d+)?)/)
    || s.match(/scores? (?:are|were|of) ([\d\s.,and]+?)\.?\s*what .*?average (?:of )?(\d+(?:\.\d+)?)/);
  if (m) {
    const list = m[1].match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    const target = Number(m[2]);
    if (list.length >= 1) {
      const needed = target * (list.length + 1) - list.reduce((a, b) => a + b, 0);
      return hit(`Needs ${fmt(target)} × ${list.length + 1} = ${fmt(target * (list.length + 1))} total; already has ${fmt(list.reduce((a, b) => a + b, 0))}, so the next score must be ${fmt(needed)}.`, 'math', 0.98);
    }
  }

  // --- fractions -----------------------------------------------------
  m = s.match(new RegExp(String.raw`what is ${N}\/(\d+) of ${N}`))
    || s.match(new RegExp(String.raw`${N}\/(\d+) of ${N}(?: is|\?|$)`));
  if (m && Number(m[2]) !== 0) {
    const v = Number(m[1]) / Number(m[2]) * Number(m[3]);
    return hit(`${m[1]}/${m[2]} of ${fmt(Number(m[3]))} = ${fmt(v)}.`, 'math', 0.99);
  }
  m = s.match(/(?:spends?|spent|uses?|used|eats?|ate|gives? away|gave away) (\d+)\/(\d+) of \$?(\d+(?:\.\d+)?).*?(?:left|remain)/);
  if (m && Number(m[2]) !== 0) {
    const total = Number(m[3]);
    const used = Number(m[1]) / Number(m[2]) * total;
    return hit(`${m[1]}/${m[2]} of ${fmt(total)} is ${fmt(used)}, leaving ${fmt(total - used)}.`, 'math', 0.98);
  }
  m = s.match(/(?:had|has) (\d+)\/(\d+).*?(?:ate|eats?|used|uses?|gave|gives?) (\d+)\/(\d+).*?(?:left|remain)/);
  if (m && Number(m[2]) !== 0 && Number(m[4]) !== 0) {
    const n = Number(m[1]) * Number(m[4]) - Number(m[3]) * Number(m[2]);
    const d = Number(m[2]) * Number(m[4]);
    return hit(`${m[1]}/${m[2]} − ${m[3]}/${m[4]} = ${fracStr(n, d)} left.`, 'math', 0.98);
  }
  m = s.match(/simplify (\d+)\/(\d+)/);
  if (m) {
    const r = fracStr(Number(m[1]), Number(m[2]));
    if (r) return hit(`${m[1]}/${m[2]} simplifies to ${r}.`, 'math', 0.99);
    return null;
  }
  m = s.match(/^(?:what is )?(\d+)\/(\d+)\s*([+\-x*])\s*(\d+)\/(\d+)$/);
  if (m && Number(m[2]) !== 0 && Number(m[5]) !== 0) {
    const [a, b, op, c, d] = [Number(m[1]), Number(m[2]), m[3], Number(m[4]), Number(m[5])];
    let r;
    if (op === '+') r = fracStr(a * d + c * b, b * d);
    else if (op === '-') r = fracStr(a * d - c * b, b * d);
    else r = fracStr(a * c, b * d);
    return hit(`${a}/${b} ${op === 'x' ? '×' : op} ${c}/${d} = ${r}.`, 'math', 0.99);
  }
  m = s.match(/half of (\d+(?:\.\d+)?)/);
  if (m) return hit(`Half of ${fmt(Number(m[1]))} is ${fmt(Number(m[1]) / 2)}.`, 'math', 0.99);
  m = s.match(/quarter of (\d+(?:\.\d+)?)/);
  if (m) return hit(`A quarter of ${fmt(Number(m[1]))} is ${fmt(Number(m[1]) / 4)}.`, 'math', 0.99);

  // --- shopping / geometry / sequences -------------------------------
  m = s.match(/buys? (\d+) .*?at \$?(\d+(?:\.\d+)?) each and (\d+) .*?at \$?(\d+(?:\.\d+)?) each/);
  if (m) {
    const total = Number(m[1]) * Number(m[2]) + Number(m[3]) * Number(m[4]);
    const paid = s.match(/(?:pays?|paid|with) \$?(\d+(?:\.\d+)?)/);
    if (paid && /change/.test(s)) {
      return hit(`Total ${money(total)}; change from ${money(Number(paid[1]))} is ${money(Number(paid[1]) - total)}.`, 'math', 0.98);
    }
    return hit(`${m[1]} × ${money(Number(m[2]))} + ${m[3]} × ${money(Number(m[4]))} = ${money(total)}.`, 'math', 0.98);
  }
  m = s.match(/(\d+) .*?cost \$?(\d+(?:\.\d+)?)(?: in total| altogether| total)?\.?\s*how much (?:is|does) (?:each|one)/)
    || s.match(/how much (?:is|does) each.*?(\d+) .*?cost \$?(\d+(?:\.\d+)?)/);
  if (m && Number(m[1]) !== 0) {
    return hit(`${money(Number(m[2]))} ÷ ${m[1]} = ${money(Number(m[2]) / Number(m[1]))} each.`, 'math', 0.98);
  }
  m = s.match(/(perimeter|area).*?rectangle.*?(?:length|long).*?(\d+(?:\.\d+)?).*?(?:width|wide).*?(\d+(?:\.\d+)?)/)
    || s.match(/rectangle.*?(?:length|long).*?(\d+(?:\.\d+)?).*?(?:width|wide).*?(\d+(?:\.\d+)?).*?(perimeter|area)/)
    || s.match(/(perimeter|area).*?rectangle.*?(\d+(?:\.\d+)?)\s*(?:by|x|×)\s*(\d+(?:\.\d+)?)/);
  if (m) {
    const kind = m[3] && /perimeter|area/.test(m[3]) ? m[3] : m[1];
    const dims = kind === m[1] ? [Number(m[2]), Number(m[3])] : [Number(m[1]), Number(m[2])];
    if (kind === 'perimeter') {
      return hit(`Perimeter = 2 × (${fmt(dims[0])} + ${fmt(dims[1])}) = ${fmt(2 * (dims[0] + dims[1]))}.`, 'math', 0.99);
    }
    return hit(`Area = ${fmt(dims[0])} × ${fmt(dims[1])} = ${fmt(dims[0] * dims[1])}.`, 'math', 0.99);
  }
  m = s.match(/(?:3|three) consecutive (?:integers|numbers).*?sum (?:is|of) (\d+(?:\.\d+)?)/)
    || s.match(/sum of (?:3|three) consecutive (?:integers|numbers) is (\d+(?:\.\d+)?)/);
  if (m) {
    const mid = Number(m[1]) / 3;
    return hit(`The middle number is ${fmt(Number(m[1]))} ÷ 3 = ${fmt(mid)}, so the numbers are ${fmt(mid - 1)}, ${fmt(mid)} and ${fmt(mid + 1)}.`, 'math', 0.98);
  }
  m = s.match(/(?:split|divide) \$?(\d+(?:\.\d+)?)(?: equally)? (?:between|among|by) (\d+)/);
  if (m && Number(m[2]) !== 0) {
    return hit(`${money(Number(m[1]))} ÷ ${m[2]} = ${money(Number(m[1]) / Number(m[2]))} each.`, 'math', 0.98);
  }

  // Plain expression fallback (safe parser below, no eval).
  const exprM = s.match(/^(?:what is|calculate|compute|solve|how much is)\s+([\d\s.+\-*/%()^]+)$/)
    || s.match(/^([\d\s.+\-*/%()^]+)$/);
  if (exprM && /\d/.test(exprM[1]) && /[+\-*/%^]/.test(exprM[1])) {
    try {
      const v = evalJsExpression(exprM[1].replace(/\^/g, '**'), new Map());
      if (typeof v === 'number' && Number.isFinite(v)) {
        return hit(`${exprM[1].trim()} = ${fmt(v)}.`, 'math', 0.99);
      }
    } catch { /* fall through to null */ }
  }
  return null;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ------------------------------------------------------------------
// Logic: simple syllogisms, ordering puzzles, true/false.
// ------------------------------------------------------------------
const sing = (w) => w.trim().replace(/^(a|an|the) /, '')
  .replace(/ies$/, 'y').replace(/ses$/, 's').replace(/s$/, '');

function logicAnswer(rawText, norm) {
  const s = stripPunct(norm);
  let m;

  // If-then (modus ponens + invalid converse)
  m = s.match(/^if ([^.]+?) then ([^.]+)\.\s*([^.]+)\.\s*(?:is|does|will) (.+?)(?: true)?$/);
  if (m) {
    const [, cond, result, premise, asked] = m;
    const clean = (x) => x.replace(/\b(is|are|was|were|the|a|an)\b/g, '').replace(/\s+/g, ' ').trim();
    if (clean(premise) === clean(cond) && clean(asked) === clean(result)) {
      return hit(`Yes. If ${cond}, then ${result}; and ${premise} — so ${result}.`, 'logic', 0.95);
    }
    if (clean(premise) === clean(result) && clean(asked) === clean(cond)) {
      return hit(`Not necessarily. "${result}" could happen for other reasons; the rule only goes one way.`, 'logic', 0.95);
    }
  }

  // Syllogisms: All A are B. All B are C. Are all A C? (etc.)
  const prem = [...s.matchAll(/\b(all|no|some) ([a-z ]+?) are ([a-z ]+?)(?=[.;]|\s+are\s|\s+is\s|$)/g)]
    .map((x) => ({ q: x[1], a: sing(x[2]), b: sing(x[3]) }));
  const concl = s.match(/\bare (all|any|some) ([a-z ]+?) ([a-z ]+?)$/)
    || s.match(/\bis (?:every|each) ([a-z ]+?) (?:a |an )?([a-z ]+?)$/);
  if (prem.length >= 2 && concl) {
    const cq = concl[1] === 'any' ? 'some' : concl[1];
    const ca = sing(concl[2]); const cb = sing(concl[3]);
    const [p1, p2] = prem;
    // Chain A->B, B->C (either premise order)
    const chain = (p1.b === p2.a && p1.a === ca && p2.b === cb)
      ? [p1, p2]
      : (p2.b === p1.a && p2.a === ca && p1.b === cb) ? [p2, p1] : null;
    if (chain) {
      const [first, second] = chain;
      if (first.q === 'all' && second.q === 'all' && cq === 'all') {
        return hit(`Yes. All ${ca}s are ${first.b}s, and all ${first.b}s are ${cb}s, so all ${ca}s are ${cb}s.`, 'logic', 0.97);
      }
      if (first.q === 'some' && second.q === 'all') {
        return hit(`Yes — at least some. The ${ca}s that are ${first.b}s must also be ${cb}s.`, 'logic', 0.95);
      }
      if (second.q === 'no' && (first.q === 'all' || first.q === 'some')) {
        return hit(`No. ${first.q === 'all' ? 'All' : 'Some'} ${ca}s are ${first.b}s, and no ${first.b}s are ${cb}s, so those ${ca}s cannot be ${cb}s.`, 'logic', 0.95);
      }
      if (first.q === 'no') {
        return hit(`That doesn't follow. Knowing no ${ca}s are ${first.b}s says nothing certain about ${cb}s.`, 'logic', 0.9);
      }
    }
    // Classic invalid form: All A are B. All C are B. Are all A C?
    if (p1.q === 'all' && p2.q === 'all' && p1.b === p2.b && ca !== cb) {
      return hit(`Not necessarily. Both being ${p1.b}s does not make ${ca}s into ${cb}s — that conclusion doesn't follow.`, 'logic', 0.95);
    }
    return hit('That conclusion doesn\'t strictly follow from those premises alone.', 'logic', 0.8);
  }

  // Ordering puzzles: "Alice is taller than Bob. Bob is taller than
  // Carol. Who is tallest?" Names keep original capitalization.
  const REL = {
    taller: 1, shorter: -1, older: 1, younger: -1, faster: 1, slower: -1,
    bigger: 1, smaller: -1, stronger: 1, weaker: -1, richer: 1, poorer: -1,
    heavier: 1, lighter: -1, smarter: 1
  };
  const SUPER = {
    tallest: [1, 'tallest'], shortest: [-1, 'shortest'],
    oldest: [1, 'oldest'], youngest: [-1, 'youngest'],
    fastest: [1, 'fastest'], slowest: [-1, 'slowest'],
    biggest: [1, 'biggest'], smallest: [-1, 'smallest'],
    strongest: [1, 'strongest'], weakest: [-1, 'weakest'],
    richest: [1, 'richest'], poorest: [-1, 'poorest'],
    heaviest: [1, 'heaviest'], lightest: [-1, 'lightest']
  };
  const edges = [...String(rawText).matchAll(
    /\b([A-Z][a-z]+) is (taller|shorter|older|younger|faster|slower|bigger|smaller|stronger|weaker|richer|poorer|heavier|lighter|smarter) than ([A-Z][a-z]+)\b/g)];
  if (edges.length >= 1) {
    const greater = new Map(); // name -> set of names it exceeds
    const lesser = new Map();
    const nodes = new Set();
    const add = (map, k, v) => {
      if (!map.has(k)) map.set(k, new Set());
      map.get(k).add(v);
    };
    for (const [, a, rel, b] of edges) {
      nodes.add(a); nodes.add(b);
      const [hi, lo] = REL[rel] === 1 ? [a, b] : [b, a];
      add(greater, hi, lo);
      add(lesser, lo, hi);
    }
    const orderM = s.match(/order .*?from (tallest|oldest|fastest|biggest|strongest|richest|heaviest) to (shortest|youngest|slowest|smallest|weakest|poorest|lightest)/);
    if (orderM && nodes.size >= 2) {
      // Topological sort; only answer if it is a total order.
      const remaining = new Set(nodes);
      const sorted = [];
      while (remaining.size) {
        const roots = [...remaining].filter(
          (n) => ![...(lesser.get(n) ?? [])].some((x) => remaining.has(x)));
        if (roots.length !== 1) break;
        sorted.push(roots[0]);
        remaining.delete(roots[0]);
      }
      if (remaining.size === 0) {
        return hit(`From ${orderM[1]} to ${orderM[2]}: ${sorted.join(' > ')}.`, 'logic', 0.97);
      }
      return hit('There isn\'t enough information to put them in a full order.', 'logic', 0.85);
    }
    const whoM = s.match(/who is (?:the )?(tallest|shortest|oldest|youngest|fastest|slowest|biggest|smallest|strongest|weakest|richest|poorest|heaviest|lightest)/);
    if (whoM && nodes.size >= 2) {
      const [dir, label] = SUPER[whoM[1]];
      const beaten = dir === 1 ? lesser : greater;
      const candidates = [...nodes].filter((n) => !(beaten.get(n)?.size));
      if (candidates.length === 1) {
        return hit(`${candidates[0]} is the ${label}.`, 'logic', 0.97);
      }
      return hit(`Can't tell for sure — it could be ${candidates.join(' or ')} from what's given.`, 'logic', 0.85);
    }
    const cmpM = String(rawText).match(
      /is ([A-Z][a-z]+) (taller|shorter|older|younger|faster|slower|bigger|smaller) than ([A-Z][a-z]+)/);
    if (cmpM) {
      // Reachability in the greater-than graph.
      const reach = (from, to) => {
        const seen = new Set(); const stack = [from];
        while (stack.length) {
          const cur = stack.pop();
          if (cur === to) return true;
          if (seen.has(cur)) continue;
          seen.add(cur);
          for (const nx of greater.get(cur) ?? []) stack.push(nx);
        }
        return false;
      };
      const [, a, rel, b] = cmpM;
      const [hi, lo] = REL[rel] === 1 ? [a, b] : [b, a];
      if (reach(hi, lo)) return hit(`Yes, ${a} is ${rel} than ${b} — it follows from the chain.`, 'logic', 0.97);
      if (reach(lo, hi)) return hit(`No, it's the other way: ${b} is ${rel} than ${a}.`, 'logic', 0.97);
      return hit('Can\'t tell from what\'s given.', 'logic', 0.85);
    }
  }

  // True / false
  m = s.match(/^(?:true or false|is it true that|true\/false)[:\s]+(.+)$/)
    || s.match(/^(.+?),? true or false$/);
  if (m) {
    const verdict = evaluateProposition(m[1].trim());
    if (verdict) {
      return hit(`${verdict.value ? 'True' : 'False'} — ${verdict.why}`, 'logic', 0.97);
    }
    return null; // unknown proposition: honest null, never guess
  }
  return null;
}

const PROPOSITIONS = new Map(Object.entries({
  'the earth is flat': [false, 'Earth is an oblate spheroid.'],
  'earth is flat': [false, 'Earth is an oblate spheroid.'],
  'the sun rises in the east': [true, 'the sun rises in the east and sets in the west.'],
  'the sun rises in the west': [false, 'the sun rises in the east.'],
  'spiders have eight legs': [true, 'spiders have 8 legs (insects have 6).'],
  'spiders have six legs': [false, 'spiders have 8 legs.'],
  'sharks are mammals': [false, 'sharks are fish.'],
  'dolphins are mammals': [true, 'dolphins breathe air and nurse their young.'],
  'bats are blind': [false, 'bats can see; many also use echolocation.'],
  'penguins can fly': [false, 'penguins are flightless swimmers.'],
  'gold is a metal': [true, 'gold is a metallic element, Au.'],
  'ice is hot': [false, 'ice is frozen water.'],
  'water is wet': [true, 'liquid water wets surfaces it touches.'],
  'paris is in france': [true, 'Paris is the capital of France.'],
  'paris is in italy': [false, 'Paris is in France; Rome is in Italy.'],
  'tokyo is in japan': [true, 'Tokyo is the capital of Japan.'],
  'cats are mammals': [true, 'cats are warm-blooded and nurse their young.'],
  'cats are reptiles': [false, 'cats are mammals.'],
  'the moon is a star': [false, 'the Moon is Earth\'s natural satellite.'],
  'humans have five senses': [true, 'sight, hearing, smell, taste and touch are the classic five.'],
  'lightning never strikes the same place twice': [false, 'tall buildings get struck repeatedly.'],
  'the great wall of china is visible from space': [false, 'it is not visible to the naked eye from orbit.'],
  'humans use only ten percent of their brains': [false, 'brain imaging shows virtually all parts are active over a day.'],
  'we use only 10% of our brains': [false, 'brain imaging shows virtually all parts are active over a day.'],
}));

function evaluateProposition(prop) {
  const p = stripPunct(prop).replace(/^(that|the statement that) /, '');
  if (PROPOSITIONS.has(p)) {
    const [value, why] = PROPOSITIONS.get(p);
    return { value, why };
  }
  let m = p.match(/^(\d+(?:\.\d+)?) is (even|odd|prime)$/);
  if (m) {
    const n = Number(m[1]);
    if (!Number.isInteger(n)) return null;
    let value;
    if (m[2] === 'even') value = n % 2 === 0;
    else if (m[2] === 'odd') value = n % 2 !== 0;
    else {
      value = n >= 2;
      for (let d = 2; d * d <= n && value; d++) if (n % d === 0) value = false;
    }
    return { value, why: `${n} is ${value ? '' : 'not '}${m[2]}.` };
  }
  m = p.match(/^([\d\s.+\-*/%()]+?)\s*(=|==|equals|is equal to|>|<|>=|<=)\s*([\d\s.+\-*/%()]+)$/);
  if (m) {
    try {
      const a = evalJsExpression(m[1], new Map());
      const b = evalJsExpression(m[3], new Map());
      if (typeof a !== 'number' || typeof b !== 'number') return null;
      const ops = {
        '=': a === b, '==': a === b, equals: a === b, 'is equal to': a === b,
        '>': a > b, '<': a < b, '>=': a >= b, '<=': a <= b
      };
      return { value: ops[m[2]], why: `${m[1].trim()} = ${fmt(a)} and ${m[3].trim()} = ${fmt(b)}.` };
    } catch { return null; }
  }
  // "<entity> is a/an <category>" against the knowledge base.
  m = p.match(/^(.+?) is (?:a|an|the) ([a-z ]+)$/);
  if (m) {
    const e = ENTITY_BY_KEY.get(m[1].trim());
    if (e) {
      const claimed = sing(m[2]);
      const value = claimed === e.category
        || (claimed === 'singer' && e.category === 'artist')
        || (claimed === 'rapper' && e.category === 'artist')
        || (claimed === 'athlete' && e.category === 'sports')
        || (claimed === 'company' && (e.category === 'brand' || e.category === 'tech'))
        || (claimed === 'video game' && e.category === 'game')
        || (claimed === 'country' && false);
      return {
        value,
        why: value ? `${e.name} is indeed in the ${e.category} category.`
          : `${e.name} is ${/^[aeiou]/.test(e.category) ? 'an' : 'a'} ${e.category}, not ${/^[aeiou]/.test(claimed) ? 'an' : 'a'} ${claimed}.`
      };
    }
  }
  return null;
}

// ------------------------------------------------------------------
// Code questions: concept explanations + JS output prediction.
// The snippet runner is a small hand-written parser/interpreter for a
// safe subset of JS — it never uses eval/Function, has a step budget,
// and returns null on anything outside the subset.
// ------------------------------------------------------------------
const CODE_CONCEPTS = {
  loop: 'In programming, a loop repeats a block of code while a condition holds — e.g. a for loop counting 0 to 4 runs its body 5 times.',
  'for loop': 'A for loop repeats code a set number of times: for (let i = 0; i < 5; i++) runs with i = 0, 1, 2, 3, 4.',
  'while loop': 'A while loop repeats code as long as its condition is true; if the condition never becomes false, it loops forever.',
  function: 'A function is a reusable named block of code that takes inputs (parameters) and can return an output, e.g. function add(a, b) { return a + b; }.',
  variable: 'A variable is a named container for a value that can change, e.g. let score = 10; then score = 12.',
  constant: 'A constant (const in JavaScript) is a named value that cannot be reassigned after it is set.',
  array: 'An array is an ordered list of values, e.g. [10, 20, 30]; you read items by index starting at 0, so arr[1] is 20.',
  object: 'An object groups named values (properties), e.g. { name: "Sam", age: 20 }; you read them with dot notation: user.age.',
  string: 'A string is text data, written in quotes: "hello". Strings have a length and methods like toUpperCase().',
  boolean: 'A boolean is a true/false value, used in conditions like if (isReady) { ... }.',
  integer: 'An integer is a whole number with no decimal part, like 3, 0 or -7.',
  api: 'API stands for Application Programming Interface: a defined way for programs to talk to each other, e.g. a weather API returns forecast data when your app requests it.',
  bug: 'In programming, a bug is a flaw in code that makes it behave wrongly; finding and fixing bugs is called debugging.',
  debugging: 'Debugging is finding and fixing errors in code, usually by reading error messages, adding logs, and testing small pieces at a time.',
  compiler: 'A compiler translates a whole program into machine code before it runs (like C++); errors are caught at compile time.',
  interpreter: 'An interpreter runs code line by line at runtime (like Python or JavaScript in a browser) instead of compiling it all first.',
  algorithm: 'An algorithm is a step-by-step procedure for solving a problem, like binary search repeatedly halving a sorted list to find a value.',
  recursion: 'Recursion is when a function calls itself on a smaller input until it hits a base case, e.g. factorial(n) = n * factorial(n - 1).',
  class: 'A class is a blueprint for creating objects with shared properties and methods, e.g. class Dog { bark() { ... } }.',
  conditional: 'A conditional (if/else) runs different code depending on whether a condition is true or false.',
  'if statement': 'An if statement runs a block only when its condition is true, with else for the false case.',
  parameter: 'A parameter is the named input in a function definition: in function add(a, b), a and b are parameters.',
  argument: 'An argument is the actual value passed when calling a function: in add(2, 3), 2 and 3 are arguments.',
  return: 'return ends a function and hands a value back to the caller; without it a JavaScript function returns undefined.',
  syntax: 'Syntax is the grammar of a programming language — the exact symbols and structure code must follow to be valid.',
  'syntax error': 'A syntax error means the code breaks the language\'s grammar (like a missing bracket), so it cannot run at all.',
  html: 'HTML (HyperText Markup Language) structures web pages with elements like <h1> headings, <p> paragraphs and <a> links.',
  css: 'CSS (Cascading Style Sheets) styles web pages: layout, colors, fonts and spacing.',
  javascript: 'JavaScript is the programming language that runs in web browsers and, via Node.js, on servers; it makes pages interactive.',
  python: 'Python is a readable general-purpose language popular for backends, automation, data science and AI.',
  database: 'A database is an organized store of data that programs can query and update, e.g. a table of users with names and emails.',
  server: 'A server is a computer (or program) that provides services or data to other computers, called clients, over a network.',
  client: 'A client is the side that requests data or services from a server — your browser is a client of a website\'s server.',
  frontend: 'The frontend is the part of an app users see and interact with: layout, buttons and styling in the browser.',
  backend: 'The backend is the server-side part of an app: databases, business logic and APIs behind the frontend.',
  git: 'Git is a version-control system that tracks changes to code so teams can collaborate, branch, and undo mistakes.',
  json: 'JSON (JavaScript Object Notation) is a text format for structured data, e.g. {"name": "Sam", "age": 20}, used by most APIs.',
  null: 'null is an intentional "no value" in JavaScript — a variable deliberately set to nothing.',
  undefined: 'undefined means a variable has been declared but not given a value yet (or a property does not exist).',
  operator: 'An operator performs an action on values: + adds, === compares strictly, && means "and", ! means "not".',
  scope: 'Scope is where a variable can be accessed; variables declared inside a function or block are not visible outside it.',
  event: 'An event is something that happens that code can react to, like a button click, a key press, or a message arriving.',
  callback: 'A callback is a function passed to another function to be called later, e.g. when a click happens or data arrives.',
  promise: 'A Promise in JavaScript represents a value that will arrive later (like a network response); you handle it with .then() or await.',
  'async await': 'async/await lets you write asynchronous JavaScript that reads like normal sequential code while waiting for Promises.',
  'data type': 'A data type is the kind of a value: number, string, boolean, array, object, null or undefined in JavaScript.',
  'index': 'An index is a position in a list, counting from 0: in ["a", "b", "c"], "b" is at index 1.',
  'boolean logic': 'Boolean logic combines true/false values with AND (&&), OR (||) and NOT (!).',
};

const CODE_DIFFERENCES = {
  '==|===': '== compares with type conversion ("5" == 5 is true); === compares strictly without conversion ("5" === 5 is false). Prefer ===.',
  'const|let': 'let declares a variable you can reassign; const declares one you cannot reassign (though objects/arrays declared with const can still be mutated).',
  'backend|frontend': 'Frontend is what users see in the browser; backend is the server, database and APIs behind it.',
  'compiler|interpreter': 'A compiler translates the whole program before running it; an interpreter executes it line by line at runtime.',
  'null|undefined': 'null is deliberately "no value"; undefined means no value has been assigned yet.',
  'argument|parameter': 'Parameters are the names in the function definition; arguments are the actual values passed in a call.',
  'java|javascript': 'Java and JavaScript are unrelated languages despite the name: Java is a compiled, class-based language; JavaScript is the language of the web browser.',
  'var|let': 'var is the old function-scoped declaration; let is block-scoped and safer — prefer let and const in modern JavaScript.',
  'array|object': 'Arrays are ordered lists accessed by numeric index; objects are collections of named properties accessed by key.',
};

function codeConceptAnswer(norm) {
  const s = stripPunct(norm);
  let m = s.match(/(?:difference between|diff between) (.+?) and (.+?)(?: in (?:coding|programming|javascript|js))?$/)
    || s.match(/^(.+?) vs\.? (.+?)(?: in (?:coding|programming|javascript|js))?$/);
  if (m) {
    const key = [m[1].trim(), m[2].trim()].sort().join('|');
    if (CODE_DIFFERENCES[key]) return hit(CODE_DIFFERENCES[key], 'code', 0.95);
    return null;
  }
  m = s.match(/^(?:what is|whats|what's|explain|define|what does) (?:a |an |the )?(.+?)(?: mean| stand for)?(?: in (?:coding|programming|javascript|js|code))?$/);
  if (!m) return null;
  const candidate = m[1].trim();
  if (CODE_CONCEPTS[candidate]) {
    // Ambiguous everyday words need a coding cue.
    const ambiguous = ['bug', 'python', 'string', 'class', 'event', 'client', 'server', 'scope', 'index'];
    if (ambiguous.includes(candidate)
        && !/(coding|programming|javascript|js|code|computer)/.test(s)) return null;
    return hit(CODE_CONCEPTS[candidate], 'code', 0.95);
  }
  // Longest concept contained in the question ("what is a for loop in js")
  const contained = Object.keys(CODE_CONCEPTS)
    .filter((k) => new RegExp(`\\b${escRe(k)}\\b`).test(candidate))
    .sort((a, b) => b.length - a.length)[0];
  if (contained && /(coding|programming|javascript|js|code|computer)/.test(s)) {
    return hit(CODE_CONCEPTS[contained], 'code', 0.9);
  }
  return null;
}

// --- tiny JS subset interpreter -------------------------------------
class Unsupported extends Error {}
class RefMissing extends Error {
  constructor(name) { super(name); this.refName = name; }
}

function tokenizeJs(code) {
  const tokens = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) throw new Unsupported('comment');
      i = end + 2;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] ?? ''))) {
      const num = code.slice(i).match(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|^\.\d+/)[0];
      tokens.push({ t: 'num', v: Number(num) });
      i += num.length;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1; let out = '';
      while (j < code.length && code[j] !== c) {
        if (code[j] === '\\') {
          const esc = code[j + 1];
          out += { n: '\n', t: '\t', r: '\r' }[esc] ?? esc;
          j += 2;
        } else if (c === '`' && code[j] === '$' && code[j + 1] === '{') {
          throw new Unsupported('template interpolation');
        } else {
          out += code[j];
          j++;
        }
      }
      if (j >= code.length) throw new Unsupported('unterminated string');
      tokens.push({ t: 'str', v: out });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const id = code.slice(i).match(/^[A-Za-z_$][\w$]*/)[0];
      tokens.push({ t: 'id', v: id });
      i += id.length;
      continue;
    }
    const three = code.slice(i, i + 3);
    const two = code.slice(i, i + 2);
    if (['===', '!=='].includes(three)) {
      tokens.push({ t: 'op', v: three }); i += 3; continue;
    }
    if (['==', '!=', '>=', '<=', '&&', '||', '++', '--', '+=', '-=',
      '*=', '/=', '%=', '=>', '**'].includes(two)) {
      tokens.push({ t: 'op', v: two }); i += 2; continue;
    }
    if ('+-*/%<>=!()[]{};,.?:'.includes(c)) {
      tokens.push({ t: 'op', v: c }); i++; continue;
    }
    throw new Unsupported(`char ${c}`);
  }
  tokens.push({ t: 'eof', v: null });
  return tokens;
}

class JsParser {
  constructor(tokens) { this.tokens = tokens; this.pos = 0; }
  peek(k = 0) { return this.tokens[Math.min(this.pos + k, this.tokens.length - 1)]; }
  next() { return this.tokens[this.pos++]; }
  expect(v) {
    const tok = this.next();
    if (tok.v !== v) throw new Unsupported(`expected ${v} got ${tok.v}`);
  }
  eat(v) {
    if (this.peek().v === v) { this.pos++; return true; }
    return false;
  }

  parseProgram(end = null) {
    const body = [];
    while (this.peek().t !== 'eof' && this.peek().v !== end) {
      body.push(this.parseStatement());
    }
    return body;
  }

  parseStatement() {
    const tok = this.peek();
    if (tok.v === '{') {
      this.next();
      const body = this.parseProgram('}');
      this.expect('}');
      return { type: 'block', body };
    }
    if (tok.t === 'id') {
      if (['let', 'const', 'var'].includes(tok.v)) {
        this.next();
        const decls = [];
        for (;;) {
          const name = this.next();
          if (name.t !== 'id') throw new Unsupported('decl name');
          let init = null;
          if (this.eat('=')) init = this.parseAssign();
          decls.push({ name: name.v, init });
          if (!this.eat(',')) break;
        }
        this.eat(';');
        return { type: 'decl', decls };
      }
      if (tok.v === 'function') {
        this.next();
        const name = this.next();
        if (name.t !== 'id') throw new Unsupported('fn name');
        const fn = this.parseFunctionRest();
        return { type: 'funcdecl', name: name.v, ...fn };
      }
      if (tok.v === 'return') {
        this.next();
        const value = (this.peek().v === ';' || this.peek().v === '}'
          || this.peek().t === 'eof') ? null : this.parseAssign();
        this.eat(';');
        return { type: 'return', value };
      }
      if (tok.v === 'if') {
        this.next();
        this.expect('(');
        const cond = this.parseAssign();
        this.expect(')');
        const then = this.parseStatement();
        const els = this.peek().v === 'else'
          ? (this.next(), this.parseStatement()) : null;
        return { type: 'if', cond, then, els };
      }
      if (tok.v === 'while') {
        this.next();
        this.expect('(');
        const cond = this.parseAssign();
        this.expect(')');
        return { type: 'while', cond, body: this.parseStatement() };
      }
      if (tok.v === 'for') {
        this.next();
        this.expect('(');
        // for (let x of arr) / for (let x in obj)
        if (['let', 'const', 'var'].includes(this.peek().v)
            && this.peek(1).t === 'id'
            && ['of', 'in'].includes(this.peek(2).v)) {
          this.next();
          const name = this.next().v;
          const kind = this.next().v;
          const iterable = this.parseAssign();
          this.expect(')');
          return { type: 'forof', name, kind, iterable, body: this.parseStatement() };
        }
        let init = null;
        if (this.peek().v !== ';') {
          init = ['let', 'const', 'var'].includes(this.peek().v)
            ? this.parseStatement() : { type: 'expr', expr: this.parseAssign() };
          if (init.type === 'expr') this.eat(';');
        } else this.next();
        const cond = this.peek().v === ';' ? null : this.parseAssign();
        this.expect(';');
        const update = this.peek().v === ')' ? null : this.parseAssign();
        this.expect(')');
        return { type: 'for', init, cond, update, body: this.parseStatement() };
      }
      if (tok.v === 'break' || tok.v === 'continue') {
        this.next();
        this.eat(';');
        return { type: tok.v };
      }
    }
    if (tok.v === ';') { this.next(); return { type: 'empty' }; }
    const expr = this.parseAssign();
    this.eat(';');
    return { type: 'expr', expr };
  }

  parseFunctionRest() {
    this.expect('(');
    const params = [];
    while (this.peek().v !== ')') {
      const p = this.next();
      if (p.t !== 'id') throw new Unsupported('param');
      params.push(p.v);
      if (!this.eat(',')) break;
    }
    this.expect(')');
    this.expect('{');
    const body = this.parseProgram('}');
    this.expect('}');
    return { params, body };
  }

  parseAssign() {
    const left = this.parseTernary();
    const op = this.peek().v;
    if (['=', '+=', '-=', '*=', '/=', '%='].includes(op)) {
      if (!['id', 'index', 'member'].includes(left.type)) {
        throw new Unsupported('assign target');
      }
      this.next();
      return { type: 'assign', op, target: left, value: this.parseAssign() };
    }
    return left;
  }

  parseTernary() {
    const cond = this.parseBinary(0);
    if (this.eat('?')) {
      const then = this.parseAssign();
      this.expect(':');
      const els = this.parseAssign();
      return { type: 'ternary', cond, then, els };
    }
    return cond;
  }

  parseBinary(level) {
    const LEVELS = [
      ['||'], ['&&'], ['===', '!==', '==', '!='],
      ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%'], ['**']
    ];
    if (level >= LEVELS.length) return this.parseUnary();
    let left = this.parseBinary(level + 1);
    while (LEVELS[level].includes(this.peek().v)) {
      const op = this.next().v;
      const right = this.parseBinary(level + 1);
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  parseUnary() {
    const tok = this.peek();
    if (['!', '-', '+'].includes(tok.v)) {
      this.next();
      return { type: 'unary', op: tok.v, arg: this.parseUnary() };
    }
    if (tok.t === 'id' && tok.v === 'typeof') {
      this.next();
      return { type: 'typeof', arg: this.parseUnary() };
    }
    if (['++', '--'].includes(tok.v)) {
      this.next();
      return { type: 'preinc', op: tok.v, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    for (;;) {
      const tok = this.peek();
      if (tok.v === '.') {
        this.next();
        const prop = this.next();
        if (prop.t !== 'id') throw new Unsupported('member');
        expr = { type: 'member', object: expr, prop: prop.v };
      } else if (tok.v === '[') {
        this.next();
        const index = this.parseAssign();
        this.expect(']');
        expr = { type: 'index', object: expr, index };
      } else if (tok.v === '(') {
        this.next();
        const args = [];
        while (this.peek().v !== ')') {
          args.push(this.parseAssign());
          if (!this.eat(',')) break;
        }
        this.expect(')');
        expr = { type: 'call', callee: expr, args };
      } else if (['++', '--'].includes(tok.v)) {
        this.next();
        expr = { type: 'postinc', op: tok.v, arg: expr };
      } else return expr;
    }
  }

  parsePrimary() {
    const tok = this.next();
    if (tok.t === 'num' || tok.t === 'str') return { type: 'lit', value: tok.v };
    if (tok.t === 'id') {
      if (tok.v === 'true') return { type: 'lit', value: true };
      if (tok.v === 'false') return { type: 'lit', value: false };
      if (tok.v === 'null') return { type: 'lit', value: null };
      if (tok.v === 'undefined') return { type: 'lit', value: undefined };
      if (tok.v === 'function') {
        if (this.peek().t === 'id') this.next();
        return { type: 'func', ...this.parseFunctionRest() };
      }
      if (this.peek().v === '=>') {
        this.next();
        return this.parseArrowRest([tok.v]);
      }
      return { type: 'id', name: tok.v };
    }
    if (tok.v === '(') {
      // Arrow function? (a, b) => ...
      let depth = 1; let j = this.pos;
      while (j < this.tokens.length && depth > 0) {
        if (this.tokens[j].v === '(') depth++;
        else if (this.tokens[j].v === ')') depth--;
        j++;
      }
      if (this.tokens[j]?.v === '=>') {
        const params = [];
        while (this.peek().v !== ')') {
          const p = this.next();
          if (p.t !== 'id') throw new Unsupported('arrow param');
          params.push(p.v);
          if (!this.eat(',')) break;
        }
        this.expect(')');
        this.expect('=>');
        return this.parseArrowRest(params);
      }
      const expr = this.parseAssign();
      this.expect(')');
      return expr;
    }
    if (tok.v === '[') {
      const elements = [];
      while (this.peek().v !== ']') {
        elements.push(this.parseAssign());
        if (!this.eat(',')) break;
      }
      this.expect(']');
      return { type: 'array', elements };
    }
    if (tok.v === '{') {
      const props = [];
      while (this.peek().v !== '}') {
        const key = this.next();
        if (!['id', 'str', 'num'].includes(key.t)) throw new Unsupported('obj key');
        let value;
        if (this.eat(':')) value = this.parseAssign();
        else if (key.t === 'id') value = { type: 'id', name: key.v };
        else throw new Unsupported('obj shorthand');
        props.push([String(key.v), value]);
        if (!this.eat(',')) break;
      }
      this.expect('}');
      return { type: 'object', props };
    }
    throw new Unsupported(`primary ${tok.v}`);
  }

  parseArrowRest(params) {
    if (this.peek().v === '{') {
      this.next();
      const body = this.parseProgram('}');
      this.expect('}');
      return { type: 'func', params, body };
    }
    return {
      type: 'func', params,
      body: [{ type: 'return', value: this.parseAssign() }]
    };
  }
}

class Env {
  constructor(parent = null) { this.vars = new Map(); this.parent = parent; }
  declare(name, value) { this.vars.set(name, value); }
  lookup(name) {
    for (let e = this; e; e = e.parent) {
      if (e.vars.has(name)) return e.vars.get(name);
    }
    throw new RefMissing(name);
  }
  assign(name, value) {
    for (let e = this; e; e = e.parent) {
      if (e.vars.has(name)) { e.vars.set(name, value); return; }
    }
    throw new RefMissing(name);
  }
}

const builtin = (fn) => ({ __builtin: fn });
const isFn = (v) => v && typeof v === 'object' && (v.__fn || v.__builtin);

function formatValue(v, nested = false) {
  if (typeof v === 'string') return nested ? `'${v}'` : v;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    return `[ ${v.map((x) => formatValue(x, true)).join(', ')} ]`
      .replace('[  ]', '[]');
  }
  if (isFn(v)) return '[Function]';
  if (typeof v === 'object') {
    const parts = Object.entries(v)
      .filter(([k]) => !k.startsWith('__'))
      .map(([k, x]) => `${k}: ${formatValue(x, true)}`);
    return `{ ${parts.join(', ')} }`;
  }
  return String(v);
}

function makeGlobals(outputs) {
  const env = new Env();
  env.declare('console', {
    log: builtin((...args) => {
      outputs.push(args.map((a) => formatValue(a)).join(' '));
      return undefined;
    })
  });
  const math = {};
  for (const name of ['max', 'min', 'floor', 'ceil', 'round', 'abs',
    'sqrt', 'pow', 'trunc', 'sign']) {
    math[name] = builtin((...a) => Math[name](...a));
  }
  math.PI = Math.PI;
  math.E = Math.E;
  env.declare('Math', math);
  env.declare('Number', builtin((v) => Number(v)));
  env.declare('String', builtin((v) => (typeof v === 'object' && v !== null
    ? formatValue(v) : String(v))));
  env.declare('Boolean', builtin((v) => Boolean(v)));
  env.declare('parseInt', builtin((v, r) => parseInt(v, r ?? 10)));
  env.declare('parseFloat', builtin((v) => parseFloat(v)));
  env.declare('isNaN', builtin((v) => Number.isNaN(Number(v))));
  env.declare('Array', { isArray: builtin((v) => Array.isArray(v)) });
  env.declare('NaN', NaN);
  env.declare('Infinity', Infinity);
  return env;
}

function memberValue(obj, prop, run) {
  if (obj === null || obj === undefined) throw new Unsupported('member of null');
  if (Array.isArray(obj)) {
    if (prop === 'length') return obj.length;
    const methods = {
      push: (...a) => obj.push(...a),
      pop: () => obj.pop(),
      shift: () => obj.shift(),
      unshift: (...a) => obj.unshift(...a),
      join: (sep = ',') => obj.join(sep),
      includes: (v) => obj.includes(v),
      indexOf: (v) => obj.indexOf(v),
      slice: (a, b) => obj.slice(a, b),
      concat: (...a) => obj.concat(...a),
      reverse: () => obj.reverse(),
      map: (f) => obj.map((v, i) => run.callValue(f, [v, i])),
      filter: (f) => obj.filter((v, i) => run.callValue(f, [v, i])),
      forEach: (f) => { obj.forEach((v, i) => run.callValue(f, [v, i])); },
      find: (f) => obj.find((v, i) => run.callValue(f, [v, i])),
      some: (f) => obj.some((v, i) => run.callValue(f, [v, i])),
      every: (f) => obj.every((v, i) => run.callValue(f, [v, i])),
      reduce: (f, init) => (init === undefined
        ? obj.reduce((acc, v, i) => run.callValue(f, [acc, v, i]))
        : obj.reduce((acc, v, i) => run.callValue(f, [acc, v, i]), init)),
    };
    if (methods[prop]) return builtin(methods[prop]);
    return undefined;
  }
  if (typeof obj === 'string') {
    if (prop === 'length') return obj.length;
    const methods = {
      toUpperCase: () => obj.toUpperCase(),
      toLowerCase: () => obj.toLowerCase(),
      trim: () => obj.trim(),
      includes: (v) => obj.includes(v),
      startsWith: (v) => obj.startsWith(v),
      endsWith: (v) => obj.endsWith(v),
      slice: (a, b) => obj.slice(a, b),
      substring: (a, b) => obj.substring(a, b),
      split: (sep) => obj.split(sep),
      replace: (a, b) => obj.replace(a, b),
      charAt: (i) => obj.charAt(i),
      indexOf: (v) => obj.indexOf(v),
      repeat: (n) => obj.repeat(Math.min(Number(n) || 0, 1000)),
    };
    if (methods[prop]) return builtin(methods[prop]);
    return undefined;
  }
  if (typeof obj === 'number') {
    if (prop === 'toFixed') return builtin((d) => obj.toFixed(d));
    if (prop === 'toString') return builtin(() => String(obj));
    return undefined;
  }
  if (typeof obj === 'object') {
    if (prop in obj) return obj[prop];
    return undefined;
  }
  return undefined;
}

const HOST_GLOBALS = new Set(['fetch', 'setTimeout', 'setInterval',
  'require', 'process', 'document', 'window', 'alert', 'prompt',
  'localStorage', 'XMLHttpRequest', 'WebSocket', 'Promise', 'Date',
  'RegExp', 'Error', 'Map', 'Set', 'Symbol', 'BigInt', 'globalThis']);

class Runner {
  constructor() { this.steps = 0; }
  tick() {
    if (++this.steps > 20000) throw new Unsupported('step budget');
  }

  execAll(body, env) {
    let result;
    for (const stmt of body) result = this.exec(stmt, env);
    return result;
  }

  exec(stmt, env) {
    this.tick();
    switch (stmt.type) {
      case 'empty': return undefined;
      case 'block': return this.execAll(stmt.body, new Env(env));
      case 'decl':
        for (const d of stmt.decls) {
          env.declare(d.name, d.init ? this.eval(d.init, env) : undefined);
        }
        return undefined;
      case 'funcdecl':
        env.declare(stmt.name, {
          __fn: true, params: stmt.params, body: stmt.body, env
        });
        return undefined;
      case 'return':
        throw { signal: 'return', value: stmt.value ? this.eval(stmt.value, env) : undefined };
      case 'break': throw { signal: 'break' };
      case 'continue': throw { signal: 'continue' };
      case 'if':
        if (this.eval(stmt.cond, env)) return this.exec(stmt.then, env);
        if (stmt.els) return this.exec(stmt.els, env);
        return undefined;
      case 'while': {
        while (this.eval(stmt.cond, env)) {
          this.tick();
          try { this.exec(stmt.body, env); } catch (e) {
            if (e.signal === 'break') break;
            if (e.signal === 'continue') continue;
            throw e;
          }
        }
        return undefined;
      }
      case 'for': {
        const loopEnv = new Env(env);
        if (stmt.init) this.exec(stmt.init, loopEnv);
        while (!stmt.cond || this.eval(stmt.cond, loopEnv)) {
          this.tick();
          try { this.exec(stmt.body, loopEnv); } catch (e) {
            if (e.signal === 'break') break;
            if (e.signal !== 'continue') throw e;
          }
          if (stmt.update) this.eval(stmt.update, loopEnv);
        }
        return undefined;
      }
      case 'forof': {
        const iterable = this.eval(stmt.iterable, env);
        const items = stmt.kind === 'of'
          ? (Array.isArray(iterable) || typeof iterable === 'string'
            ? [...iterable] : null)
          : (iterable && typeof iterable === 'object'
            ? Object.keys(iterable) : null);
        if (!items) throw new Unsupported('for-of target');
        for (const item of items) {
          this.tick();
          const loopEnv = new Env(env);
          loopEnv.declare(stmt.name, item);
          try { this.exec(stmt.body, loopEnv); } catch (e) {
            if (e.signal === 'break') break;
            if (e.signal !== 'continue') throw e;
          }
        }
        return undefined;
      }
      case 'expr': return this.eval(stmt.expr, env);
      default: throw new Unsupported(`stmt ${stmt.type}`);
    }
  }

  callValue(fn, args) {
    this.tick();
    if (fn?.__builtin) return fn.__builtin(...args);
    if (fn?.__fn) {
      const env = new Env(fn.env);
      fn.params.forEach((p, i) => env.declare(p, args[i]));
      try {
        this.execAll(fn.body, env);
      } catch (e) {
        if (e.signal === 'return') return e.value;
        throw e;
      }
      return undefined;
    }
    throw new Unsupported('not callable');
  }

  eval(node, env) {
    this.tick();
    switch (node.type) {
      case 'lit': return node.value;
      case 'id':
        // Host globals exist in real JS but not in this sandbox:
        // predicting their behavior would be fabrication.
        if (HOST_GLOBALS.has(node.name)) throw new Unsupported(node.name);
        return env.lookup(node.name);
      case 'array': return node.elements.map((e) => this.eval(e, env));
      case 'object': {
        const obj = {};
        for (const [k, v] of node.props) obj[k] = this.eval(v, env);
        return obj;
      }
      case 'func':
        return { __fn: true, params: node.params, body: node.body, env };
      case 'member':
        return memberValue(this.eval(node.object, env), node.prop, this);
      case 'index': {
        const obj = this.eval(node.object, env);
        const idx = this.eval(node.index, env);
        if (obj === null || obj === undefined) throw new Unsupported('index null');
        return obj[idx];
      }
      case 'call': {
        const fn = this.eval(node.callee, env);
        const args = node.args.map((a) => this.eval(a, env));
        return this.callValue(fn, args);
      }
      case 'typeof': {
        try {
          const v = this.eval(node.arg, env);
          if (v === null) return 'object';
          if (Array.isArray(v)) return 'object';
          if (isFn(v)) return 'function';
          return typeof v;
        } catch (e) {
          if (e instanceof RefMissing) return 'undefined';
          throw e;
        }
      }
      case 'unary': {
        const v = this.eval(node.arg, env);
        if (node.op === '!') return !v;
        if (node.op === '-') return -v;
        return +v;
      }
      case 'preinc':
      case 'postinc': {
        const delta = node.op === '++' ? 1 : -1;
        const cur = this.eval(node.arg, env);
        const next = cur + delta;
        this.assignTarget(node.arg, next, env);
        return node.type === 'preinc' ? next : cur;
      }
      case 'ternary':
        return this.eval(node.cond, env)
          ? this.eval(node.then, env) : this.eval(node.els, env);
      case 'assign': {
        let value = this.eval(node.value, env);
        if (node.op !== '=') {
          const cur = this.eval(node.target, env);
          value = applyBinary(node.op[0], cur, value);
        }
        this.assignTarget(node.target, value, env);
        return value;
      }
      case 'binary': {
        if (node.op === '&&') {
          const l = this.eval(node.left, env);
          return l ? this.eval(node.right, env) : l;
        }
        if (node.op === '||') {
          const l = this.eval(node.left, env);
          return l ? l : this.eval(node.right, env);
        }
        return applyBinary(node.op,
          this.eval(node.left, env), this.eval(node.right, env));
      }
      default: throw new Unsupported(`expr ${node.type}`);
    }
  }

  assignTarget(target, value, env) {
    if (target.type === 'id') { env.assign(target.name, value); return; }
    if (target.type === 'index') {
      const obj = this.eval(target.object, env);
      obj[this.eval(target.index, env)] = value;
      return;
    }
    if (target.type === 'member') {
      const obj = this.eval(target.object, env);
      if (obj && typeof obj === 'object') { obj[target.prop] = value; return; }
    }
    throw new Unsupported('assign target');
  }
}

function applyBinary(op, a, b) {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return a / b;
    case '%': return a % b;
    case '**': return a ** b;
    case '===': return a === b;
    case '!==': return a !== b;
    // Intentional loose equality: predicting real JS output.
    case '==': return a == b; // eslint-disable-line eqeqeq
    case '!=': return a != b; // eslint-disable-line eqeqeq
    case '<': return a < b;
    case '>': return a > b;
    case '<=': return a <= b;
    case '>=': return a >= b;
    default: throw new Unsupported(`op ${op}`);
  }
}

function evalJsExpression(expr, vars = new Map()) {
  const parser = new JsParser(tokenizeJs(expr));
  const ast = parser.parseAssign();
  if (parser.peek().t !== 'eof') throw new Unsupported('trailing tokens');
  const env = makeGlobals([]);
  for (const [k, v] of vars) env.declare(k, v);
  return new Runner().eval(ast, env);
}

function runJsSnippet(code) {
  const parser = new JsParser(tokenizeJs(code));
  const body = parser.parseProgram();
  if (parser.peek().t !== 'eof') throw new Unsupported('trailing tokens');
  const outputs = [];
  const env = makeGlobals(outputs);
  new Runner().execAll(body, env);
  return outputs;
}

function codeSnippetAnswer(rawText, norm) {
  const raw = String(rawText ?? '');
  let code = null;
  const fenced = raw.match(/```(?:js|javascript)?\s*([\s\S]*?)```/);
  if (fenced) code = fenced[1].trim();
  else if (/console\.log|let |const |var |function |for\s*\(|while\s*\(/.test(raw)) {
    const colon = raw.indexOf(':');
    const start = raw.search(/\b(let|const|var|function|for|while|console\.log)\b/);
    if (colon !== -1 && colon < start) code = raw.slice(colon + 1).trim();
    else if (start !== -1) code = raw.slice(start).trim();
    if (code) code = code.replace(/\?\s*$/, '').trim();
  }
  if (!code) return null;
  const asksOutput = /(print|output|log|result|run|does this|what happens)/.test(norm)
    || code.includes('console.log');
  if (!asksOutput) return null;
  if (code.length > 2000) return null;
  try {
    const outputs = runJsSnippet(code);
    if (!outputs.length) {
      return hit('It prints nothing (no console.log runs).', 'code', 0.9);
    }
    return hit(`It prints:\n${outputs.join('\n')}`, 'code', 0.97);
  } catch (e) {
    if (e instanceof RefMissing) {
      return hit(`That throws a ReferenceError: ${e.refName} is not defined.`, 'code', 0.9);
    }
    return null; // outside the supported subset: honest null
  }
}

// ------------------------------------------------------------------
// Language detection (script + stopwords) and phrase translation.
// ------------------------------------------------------------------
export const LANGUAGES = Object.freeze([
  ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'],
  ['pt', 'Portuguese'], ['it', 'Italian'], ['nl', 'Dutch'], ['ja', 'Japanese'],
  ['ko', 'Korean'], ['zh', 'Chinese'], ['ar', 'Arabic'], ['ru', 'Russian'],
  ['hi', 'Hindi']
].map(([code, language]) => Object.freeze({ code, language })));
const LANG_NAME = Object.fromEntries(LANGUAGES.map((l) => [l.code, l.language]));

const STOPWORDS = {
  en: 'the is and you that it was for are with his they this have from one had by word but not what all were we when your can said there use each which she how their will other about out many then them these so some her would make like him into time has look two more go see no way could people my than first water been call who oil its now find long down day did get come made may part hello hi thanks thank please yes morning night love friend'.split(' '),
  es: 'el la los las de que y en es un una con por para no se del al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos durante uno ni contra otros ese eso ante ellos esto mí antes algunos qué unos yo otro otras otra él tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mi mis tú te ti tu tus ellas nosotras vosotros hola gracias por favor buenos días'.split(' '),
  fr: 'le la les de des du un une et est je tu il elle nous vous ils elles ce cet cette ces qui que quoi dont où quand comment pourquoi pas plus très bien merci bonjour oui non avec pour dans sur sous chez entre mais ou donc car ne se son sa ses mon ma mes ton ta tes notre votre leur aux au en y être avoir faire'.split(' '),
  de: 'der die das und ist ich nicht ein eine einen einem einer eines den dem des in im am an auf für mit von zu zur zum bei nach aus über unter vor hinter neben zwischen aber oder wenn als wie so auch nur noch schon sehr mehr viel wenig danke hallo ja nein bitte guten morgen'.split(' '),
  pt: 'o a os as de e é um uma uns umas em do da dos das no na nos nas por pelo pela pelos pelas para com sem que se não mais muito como quando onde quem obrigado obrigada olá bom dia boa noite sim'.split(' '),
  it: 'il lo la i gli le di e è un una uno in con per non che del della dei delle nel nella sul sulla ma se come quando dove chi grazie ciao buongiorno sì no per favore'.split(' '),
  nl: 'de het een en ik je dat niet van te dat die in een hij het niet zijn is op aan met als voor had aan er maar om hem door over ze uit dan bij nog zal mij aan nu haar naar toe heeft hebben deze aan mijn hun dit aan bij wie tot waar wanneer hoe waarom bedankt hallo ja nee alsjeblieft goedemorgen'.split(' '),
};

export function detectLanguage(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const count = (re) => (raw.match(re) ?? []).length;
  const kana = count(/[\u3040-\u30ff]/g);
  const hangul = count(/[\uac00-\ud7af]/g);
  const han = count(/[\u4e00-\u9fff]/g);
  const arabic = count(/[\u0600-\u06ff]/g);
  const cyrillic = count(/[\u0400-\u04ff]/g);
  const devanagari = count(/[\u0900-\u097f]/g);
  const scriptTotal = kana + hangul + han + arabic + cyrillic + devanagari;
  if (scriptTotal > 0) {
    // Kana is uniquely Japanese even when kanji (Han) is mixed in.
    let code = null; let hits = 0;
    if (kana > 0) { code = 'ja'; hits = kana + han; }
    else if (hangul >= han && hangul >= arabic && hangul >= cyrillic && hangul >= devanagari) { code = 'ko'; hits = hangul; }
    else if (han >= arabic && han >= cyrillic && han >= devanagari) { code = 'zh'; hits = han; }
    else if (arabic >= cyrillic && arabic >= devanagari) { code = 'ar'; hits = arabic; }
    else if (cyrillic >= devanagari) { code = 'ru'; hits = cyrillic; }
    else { code = 'hi'; hits = devanagari; }
    const confidence = Math.min(0.98, 0.7 + 0.28 * (hits / Math.max(scriptTotal, 1)));
    return { code, lang: code, language: LANG_NAME[code], confidence };
  }

  const words = raw.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  if (!words.length) return null;
  const scores = {};
  for (const [code, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    scores[code] = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0);
  }
  // Distinctive diacritics.
  if (/ñ/.test(raw)) scores.es += 3;
  if (/[ãõ]/.test(raw)) scores.pt += 3;
  if (/ß/.test(raw)) scores.de += 3;
  if (/[äöü]/.test(raw)) scores.de += 1;
  if (/ç/.test(raw)) { scores.fr += 1; scores.pt += 1; }
  if (/[àèù]/.test(raw)) scores.fr += 1;
  if (/[áéíóú]/.test(raw)) { scores.es += 1; scores.pt += 1; }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topCode, top] = ranked[0];
  const second = ranked[1][1];
  if (top === 0) return null; // no signal: honest unknown
  if (top === second && words.length <= 2) return null; // genuinely ambiguous
  const confidence = Math.min(0.97,
    0.55 + 0.4 * ((top - second) / Math.max(top, 1)) + Math.min(0.1, top * 0.02));
  return { code: topCode, lang: topCode, language: LANG_NAME[topCode], confidence };
}

// Phrase rows: [en, es, fr, de, pt, it, nl, ja, ko, zh, ar, ru, hi]
const PHRASE_LANG_ORDER = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'ko', 'zh', 'ar', 'ru', 'hi'];
const PHRASES = [
  ['hello', 'hola', 'bonjour', 'hallo', 'olá', 'ciao', 'hallo', 'こんにちは', '안녕하세요', '你好', 'مرحبا', 'привет', 'नमस्ते'],
  ['thank you', 'gracias', 'merci', 'danke', 'obrigado', 'grazie', 'bedankt', 'ありがとう', '감사합니다', '谢谢', 'شكرا', 'спасибо', 'धन्यवाद'],
  ['please', 'por favor', "s'il vous plaît", 'bitte', 'por favor', 'per favore', 'alsjeblieft', 'お願いします', '제발', '请', 'من فضلك', 'пожалуйста', 'कृपया'],
  ['goodbye', 'adiós', 'au revoir', 'auf Wiedersehen', 'adeus', 'arrivederci', 'tot ziens', 'さようなら', '안녕히 가세요', '再见', 'مع السلامة', 'до свидания', 'अलविदा'],
  ['yes', 'sí', 'oui', 'ja', 'sim', 'sì', 'ja', 'はい', '네', '是的', 'نعم', 'да', 'हाँ'],
  ['no', 'no', 'non', 'nein', 'não', 'no', 'nee', 'いいえ', '아니요', '不', 'لا', 'нет', 'नहीं'],
  ['sorry', 'lo siento', 'désolé', 'es tut mir leid', 'desculpe', 'mi dispiace', 'het spijt me', 'ごめんなさい', '미안합니다', '对不起', 'آسف', 'извините', 'माफ़ कीजिए'],
  ['good morning', 'buenos días', 'bonjour', 'guten Morgen', 'bom dia', 'buongiorno', 'goedemorgen', 'おはようございます', '좋은 아침', '早上好', 'صباح الخير', 'доброе утро', 'सुप्रभात'],
  ['good night', 'buenas noches', 'bonne nuit', 'gute Nacht', 'boa noite', 'buonanotte', 'welterusten', 'おやすみなさい', '안녕히 주무세요', '晚安', 'تصبح على خير', 'спокойной ночи', 'शुभ रात्रि'],
  ['how are you', '¿cómo estás?', 'comment allez-vous', 'wie geht es dir', 'como você está', 'come stai', 'hoe gaat het', 'お元気ですか', '어떻게 지내세요', '你好吗', 'كيف حالك', 'как дела', 'आप कैसे हैं'],
  ['i love you', 'te quiero', "je t'aime", 'ich liebe dich', 'eu te amo', 'ti amo', 'ik hou van jou', '愛してる', '사랑해요', '我爱你', 'أحبك', 'я тебя люблю', 'मैं तुमसे प्यार करता हूँ'],
  ['friend', 'amigo', 'ami', 'Freund', 'amigo', 'amico', 'vriend', '友達', '친구', '朋友', 'صديق', 'друг', 'दोस्त'],
  ['water', 'agua', 'eau', 'Wasser', 'água', 'acqua', 'water', '水', '물', '水', 'ماء', 'вода', 'पानी'],
  ['food', 'comida', 'nourriture', 'Essen', 'comida', 'cibo', 'eten', '食べ物', '음식', '食物', 'طعام', 'еда', 'खाना'],
  ['help', 'ayuda', 'au secours', 'Hilfe', 'ajuda', 'aiuto', 'help', '助けて', '도와주세요', '帮助', 'مساعدة', 'помощь', 'मदद'],
  ['welcome', 'bienvenido', 'bienvenue', 'willkommen', 'bem-vindo', 'benvenuto', 'welkom', 'ようこそ', '환영합니다', '欢迎', 'أهلا وسهلا', 'добро пожаловать', 'स्वागत है'],
  ['congratulations', 'felicidades', 'félicitations', 'herzlichen Glückwunsch', 'parabéns', 'congratulazioni', 'gefeliciteerd', 'おめでとうございます', '축하합니다', '恭喜', 'مبروك', 'поздравляю', 'बधाई हो'],
  ['happy birthday', 'feliz cumpleaños', 'joyeux anniversaire', 'alles Gute zum Geburtstag', 'feliz aniversário', 'buon compleanno', 'gefeliciteerd met je verjaardag', '誕生日おめでとう', '생일 축하합니다', '生日快乐', 'عيد ميلاد سعيد', 'с днём рождения', 'जन्मदिन मुबारक हो'],
  ['excuse me', 'disculpe', 'excusez-moi', 'Entschuldigung', 'com licença', 'mi scusi', 'pardon', 'すみません', '실례합니다', '不好意思', 'عذرًا', 'извините', 'क्षमा कीजिए'],
  ['how much does it cost', '¿cuánto cuesta?', 'combien ça coûte', 'wie viel kostet das', 'quanto custa', 'quanto costa', 'hoeveel kost het', 'いくらですか', '얼마예요', '多少钱', 'كم السعر', 'сколько это стоит', 'यह कितने का है'],
  ['where is the bathroom', '¿dónde está el baño?', 'où sont les toilettes', 'wo ist die Toilette', 'onde fica o banheiro', "dov'è il bagno", 'waar is het toilet', 'トイレはどこですか', '화장실은 어디예요', '洗手间在哪里', 'أين الحمام', 'где туалет', 'बाथरूम कहाँ है'],
  ["i don't understand", 'no entiendo', 'je ne comprends pas', 'ich verstehe nicht', 'não entendo', 'non capisco', 'ik begrijp het niet', 'わかりません', '이해하지 못해요', '我不明白', 'لا أفهم', 'я не понимаю', 'मुझे समझ नहीं आया'],
  ['good luck', 'buena suerte', 'bonne chance', 'viel Glück', 'boa sorte', 'buona fortuna', 'veel succes', '幸運を祈ります', '행운을 빌어요', '祝你好运', 'بالتوفيق', 'удачи', 'शुभकामनाएँ'],
  ['see you later', 'hasta luego', 'à plus tard', 'bis später', 'até logo', 'a dopo', 'tot later', 'またね', '나중에 봐요', '一会儿见', 'أراك لاحقًا', 'увидимся позже', 'फिर मिलेंगे'],
  ['of course', 'por supuesto', 'bien sûr', 'natürlich', 'claro', 'certo', 'natuurlijk', 'もちろん', '물론이죠', '当然', 'بالطبع', 'конечно', 'बिल्कुल'],
];
const PHRASE_ALIASES = {
  hi: 'hello', hey: 'hello', thanks: 'thank you', bye: 'goodbye',
  'i am sorry': 'sorry', "i'm sorry": 'sorry',
  'how much is it': 'how much does it cost',
  'where is the toilet': 'where is the bathroom',
  'i do not understand': "i don't understand",
  'dont understand': "i don't understand",
  "don't understand": "i don't understand",
};
const normPhrase = (s) => stripPunct(normText(s))
  .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
const PHRASE_BY_EN = new Map(PHRASES.map((row) => [row[0], row]));
const PHRASE_REVERSE = new Map();
for (const row of PHRASES) {
  row.forEach((text, i) => {
    if (i === 0) return;
    const key = normPhrase(text).replace(/^[¿¡]+/, '');
    if (!PHRASE_REVERSE.has(key)) {
      PHRASE_REVERSE.set(key, { en: row[0], code: PHRASE_LANG_ORDER[i] });
    }
  });
}
// Common romanizations people type in chat.
for (const [roman, en, code] of [
  ['arigato', 'thank you', 'ja'], ['arigatou', 'thank you', 'ja'],
  ['konnichiwa', 'hello', 'ja'], ['sayonara', 'goodbye', 'ja'],
  ['gamsahamnida', 'thank you', 'ko'], ['annyeong', 'hello', 'ko'],
  ['xiexie', 'thank you', 'zh'], ['ni hao', 'hello', 'zh'],
  ['shukran', 'thank you', 'ar'], ['salam', 'hello', 'ar'],
  ['spasibo', 'thank you', 'ru'], ['privet', 'hello', 'ru'],
  ['dhanyavaad', 'thank you', 'hi'], ['namaste', 'hello', 'hi'],
]) PHRASE_REVERSE.set(roman, { en, code });

const LANG_ALIASES = {
  english: 'en', spanish: 'es', espanol: 'es', 'español': 'es',
  french: 'fr', francais: 'fr', 'français': 'fr',
  german: 'de', deutsch: 'de', portuguese: 'pt', 'português': 'pt',
  italian: 'it', italiano: 'it', dutch: 'nl', nederlands: 'nl',
  japanese: 'ja', korean: 'ko', chinese: 'zh', mandarin: 'zh',
  arabic: 'ar', russian: 'ru', hindi: 'hi',
};

function languageAnswer(rawText, norm) {
  const s = stripPunct(norm);
  let m = String(rawText).match(
    /(?:what language is (?:this|that)|detect (?:the )?language(?: of)?|which language is this)\s*[:\-]?\s*["“]?(.+?)["”]?\s*\??$/i);
  if (m && m[1].trim()) {
    const detected = detectLanguage(m[1].trim());
    if (detected) {
      return hit(`That looks like ${detected.language}.`, 'language', detected.confidence);
    }
    return null;
  }

  m = s.match(/^(?:how do you say|how to say|how do i say|translate|say) ["']?(.+?)["']? (?:in|to|into) ([a-zà-ÿñ]+)$/)
    || s.match(/^what is ["']?(.+?)["']? in ([a-zà-ÿñ]+)$/)
    || s.match(/^["']?(.+?)["']? in ([a-zà-ÿñ]+)(?: how do you say it)?$/);
  if (m) {
    const phrase = PHRASE_ALIASES[normPhrase(m[1])] ?? normPhrase(m[1]);
    const code = LANG_ALIASES[m[2]];
    if (!code) return null;
    const row = PHRASE_BY_EN.get(phrase);
    if (!row) return null; // phrase not in dictionary: never invent one
    const translated = row[PHRASE_LANG_ORDER.indexOf(code)];
    return hit(`"${phrase}" in ${LANG_NAME[code]} is "${translated}".`, 'translation', 0.97);
  }

  m = s.match(/^what does ["']?(.+?)["']? mean(?: in english)?$/)
    || s.match(/^["']?(.+?)["']? means what$/);
  if (m) {
    const found = PHRASE_REVERSE.get(normPhrase(m[1]).replace(/^[¿¡]+/, ''));
    if (found) {
      return hit(`"${m[1].trim()}" is ${LANG_NAME[found.code]} for "${found.en}".`, 'translation', 0.95);
    }
    return null;
  }
  return null;
}

// ------------------------------------------------------------------
// Entry point
// ------------------------------------------------------------------
export function answerKnowledge(text) {
  const raw = String(text ?? '');
  const norm = normText(raw);
  if (!norm) return null;

  // Opinion / personal / volatile shapes are never knowledge answers;
  // entities.js stance + the engine's honest-unknown path own those.
  if (/\bwhat do you think\b|\bthoughts on\b|\bdo you (like|love|hate|prefer)\b|\byour (favorite|favourite|opinion)\b|\bwho is better\b|\bwhich is better\b|\bshould i\b/.test(norm)) {
    return null;
  }
  if (/\b(price|stock|score|weather|news|today|tomorrow|right now|currently|latest)\b/.test(norm)
      && /\b(what|how much|who|when|will)\b/.test(norm)
      && !/\d/.test(norm) && !/console\.log/.test(norm)) {
    return null; // volatile: not stored, never guess
  }

  return codeSnippetAnswer(raw, norm)
    ?? languageAnswer(raw, norm)
    ?? logicAnswer(raw, norm)
    ?? mathAnswer(norm)
    ?? codeConceptAnswer(norm)
    ?? factQaAnswer(norm)
    ?? entityAnswer(norm)
    ?? null;
}

const byCategory = {};
for (const e of KNOWLEDGE_ENTITIES) {
  byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
}
export const KNOWLEDGE_STATS = Object.freeze({
  entities: KNOWLEDGE_ENTITIES.length,
  byCategory: Object.freeze(byCategory),
  factPatterns: FACT_QA.length,
  codeConcepts: Object.keys(CODE_CONCEPTS).length,
  codeDifferences: Object.keys(CODE_DIFFERENCES).length,
  phrases: PHRASES.length,
  languages: LANGUAGES.length,
});

export default answerKnowledge;

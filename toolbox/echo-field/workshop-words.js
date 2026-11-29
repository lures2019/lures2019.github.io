const DICTIONARY = new Map()
const EXAMPLE_CATALOG = new Map()
const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)?/g
const HAN = /[\u3400-\u9fff]/
const BASIC_FORMS = 'a an the i me my mine we us our ours you your yours he him his she her hers it its they them their theirs who whom whose this that these those am is are be been being was were have has had having do does did done doing can could may might will would shall should must to of for from with without and or but if as than then there at on into in by about yes no not sat went got made ran test tests'.split(' ')

const examples = {
  the:[['定冠词','Please close the door.','请把门关上。']],
  be:[['是 当 成为','I will be a teacher.','我会成为一名老师。'],['在','I will be at home.','我会在家。']],
  and:[['和 并且','I like apples and pears.','我喜欢苹果和梨。']],
  of:[['的','This is a photo of my dog.','这是我家狗狗的照片。']],
  to:[['到 向','We walk to school.','我们走路去学校。']],
  a:[['一个 一','I have a pen.','我有一支钢笔。']],
  in:[['在 里面','The keys are in the box.','钥匙在盒子里。']],
  have:[['有','They have a small garden.','他们有一个小花园。']],
  it:[['它','Will it fit in the bag?','它能装进包里吗？']],
  you:[['你 你们','You can sit here.','你可以坐这里。']],
  he:[['他','He rides his bike to school.','他骑自行车上学。']],
  for:[['给 为了','This letter is for you.','这封信是给你的。']],
  they:[['他们 她们','They are waiting for the bus.','他们在等公交车。']],
  not:[['不 没有','I am not tired.','我不累。']],
  that:[['那个','That house has a red door.','那栋房子有一扇红门。']],
  we:[['我们','We eat lunch together.','我们一起吃午饭。']],
  on:[['在 上面','Your phone is on the table.','你的手机在桌上。']],
  with:[['一起 和','She went to the park with me.','她和我一起去了公园。']],
  do:[['做','I will do my homework after dinner.','我晚饭后做作业。']],
  as:[['作为','She works as a teacher.','她是做老师的。']],
  can:[['能 会','He can speak English.','他会说英语。']],
  at:[['在','We will meet at the station.','我们会在车站见面。']],
  this:[['这个','This coat is warm.','这件外套很暖和。']],
  but:[['但是','It is cold, but I feel fine.','天气冷，但我感觉还好。']],
  from:[['从 来自','I am from a small town.','我来自一个小镇。']],
  say:[['说','What did you say?','你刚才说什么？']],
  will:[['将 会','I will call you tomorrow.','我明天会给你打电话。']],
  or:[['或 或者','Would you like tea or water?','你想喝茶还是水？']],
  she:[['她','She reads every night.','她每天晚上都读书。']],
  one:[['一 一个','I need one more chair.','我还需要一把椅子。']],
  bank:[['河岸 河边','We sat on the river bank.','我们坐在河岸上。'],['银行','I went to the bank after school.','放学后我去了银行。']],
  light:[['轻的 轻便','This bag is light.','这个包很轻。'],['光 光线','There is enough light to read.','光线足够看书。'],['灯 电灯','Please turn on the light.','请开灯。'],['点燃','Can you light the fire?','你能把火点起来吗？']],
  practice:[['练习 练 训练','I need more practice before the test.','考试前我需要多练习。'],['实践 惯例','This is a common practice at school.','这是学校里常见的做法。']],
  record:[['记录 记下','Please record what you see.','请记录你看到的内容。'],['录音 录制','We will record the song tomorrow.','我们明天会录这首歌。'],['纪录','She broke the school record.','她打破了学校纪录。']],
  present:[['礼物','I got a present from my sister.','我收到了姐姐送的礼物。'],['出席 在场','Everyone was present at the meeting.','大家都出席了会议。'],['目前 现在','At present, she lives in London.','目前她住在伦敦。'],['展示 介绍','I will present my idea to the class.','我会向全班介绍我的想法。']],
  fair:[['公平 公正','The rules are fair to everyone.','这些规则对大家都公平。'],['集市 展销','We went to the school fair.','我们去参加了学校的集市。']],
  charge:[['充电','I need to charge my phone.','我需要给手机充电。'],['收费 要价','They charge five pounds for lunch.','他们的午餐收费五英镑。'],['负责','Who is in charge of this room?','谁负责这个房间？']],
  leave:[['离开 出发','We leave for school at seven.','我们七点出发去学校。'],['留下 留给','Please leave the door open.','请让门开着。'],['假 假期','She is on leave this week.','她这周休假。']],
  book:[['书 书籍','I read a book after dinner.','我晚饭后读了一本书。'],['预订 订 预约','We need to book a room.','我们需要预订一间房。']],
  match:[['比赛 竞赛','We watched the match after school.','放学后我们看了比赛。'],['匹配 配 相配','Your shoes match your bag.','你的鞋和包很相配。']],
  right:[['正确 对的','Your answer is right.','你的回答是正确的。'],['右 右边','Turn right at the next street.','在下一条街右转。'],['权利','You have the right to say no.','你有权说不。']],
  run:[['跑 奔跑','I run in the park every morning.','我每天早上在公园跑步。'],['经营 管理','Her parents run a small shop.','她的父母经营一家小店。'],['运行','This program can run on my phone.','这个程序可以在我的手机上运行。']],
  mean:[['意思 意味','What does this word mean?','这个词是什么意思？'],['打算 意图','I did not mean to be late.','我没打算迟到。']],
  interest:[['兴趣 爱好','She has a strong interest in music.','她对音乐有浓厚的兴趣。'],['利息','The bank pays interest on the money.','银行为这笔钱支付利息。']],
  patient:[['耐心 耐心的','Please be patient with the children.','请对孩子们有耐心。'],['病人 患者','The doctor spoke to the patient.','医生跟病人说了话。']],
  miss:[['想念 思念','I miss my family when I travel.','旅行时我想念家人。'],['错过 没赶上','Do not miss the last bus.','别错过末班车。']],
  kind:[['善良 友好','It was kind of you to help me.','你肯帮我真好。'],['种类 类型','What kind of music do you like?','你喜欢哪种音乐？']],
  close:[['关 合上','Please close the window.','请关上窗户。'],['靠近 接近','Our school is close to the park.','我们学校离公园很近。'],['亲密','We are close friends.','我们是亲密的朋友。']],
  fine:[['好 很好','I feel fine today.','我今天感觉很好。'],['罚款','He had to pay a fine.','他不得不交罚款。']],
  plant:[['植物','This plant needs more water.','这株植物需要更多水。'],['种 植树','We will plant a tree here.','我们会在这里种一棵树。'],['工厂','My father works at a power plant.','我爸爸在一家发电厂工作。']],
  work:[['工作','I go to work by bus.','我坐公交车上班。'],['奏效 有用','This plan will work.','这个计划会奏效。'],['作品','This is her best work.','这是她最好的作品。']],
  watch:[['手表','My watch is five minutes fast.','我的手表快了五分钟。'],['观看 看','We watch a film every Friday.','我们每周五看一部电影。']],
  train:[['火车','The train leaves at ten.','火车十点开。'],['训练','They train hard every day.','他们每天努力训练。']],
  apple:[['苹果','She eats an apple after lunch.','她午饭后吃一个苹果。']],
  improve:[['改善 提高 改进','Reading can improve your English.','阅读可以提高你的英语水平。']],
  careful:[['小心 仔细 谨慎','Be careful when you cross the road.','过马路时要小心。']],
  environment:[['环境','We should keep our environment clean.','我们应该保持环境清洁。']],
  travel:[['旅行 旅游','I want to travel with my friends.','我想和朋友们一起旅行。']],
  prevent:[['阻止 预防 防止','Washing your hands can prevent illness.','洗手可以预防疾病。']],
  provide:[['提供','The hotel will provide breakfast.','酒店会提供早餐。']],
  enjoy:[['喜欢 享受','I enjoy reading in the evening.','我喜欢晚上读书。']],
  remember:[['记得 记住','Please remember to close the door.','请记得关门。']],
  support:[['支持','My friends support my plan.','我的朋友支持我的计划。'],['支撑','These legs support the table.','这几条腿支撑着桌子。']],
  protect:[['保护','We must protect the trees.','我们必须保护树木。']],
  useful:[['有用','This book is useful for students.','这本书对学生有用。']],
  describe:[['描述','Can you describe the room?','你能描述一下这个房间吗？']],
  replace:[['替换 代替 更换','I need to replace this old chair.','我需要换掉这把旧椅子。']],
  discover:[['发现','I hope to discover something new.','我希望发现一些新东西。']],
  quiet:[['安静','Please be quiet in the library.','请在图书馆保持安静。']],
  spend:[['花费 度过','I spend an hour reading every day.','我每天花一小时读书。']],
  change:[['改变 变化','I want to change my plan.','我想改变我的计划。'],['零钱 找零','Please keep the change.','零钱请收下。']],
  take:[['拿 带 携带','Please take an umbrella with you.','请带一把伞。'],['乘 坐','I take the bus to school.','我坐公交车上学。']],
  decide:[['决定','We need to decide what to do next.','我们得决定接下来做什么。']],
  suggest:[['建议','I suggest taking the train.','我建议坐火车。']],
  develop:[['发展 培养','We can develop a good reading habit.','我们可以培养良好的阅读习惯。']],
  natural:[['自然 天然','This park has many natural lakes.','这个公园有很多天然湖泊。']],
}

export function parseWords(text) {
  const raw = text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
  if (raw.length>60) throw new Error('每份讲义最多 60 行。请分批处理。')
  return raw.map((line,i)=>{
    const match=/^([A-Za-z][A-Za-z'’ -]{0,37}?)(?:\s*[|｜\t]\s*(.{1,80}))?$/.exec(line)
    if (!match) throw new Error('第 '+(i+1)+' 行格式有误。请用「单词 | 中文义项」。')
    return { word:match[1].trim(), meaning:match[2]?.trim() || '' }
  })
}

export async function lookup(word) {
  const key=word.toLowerCase().replaceAll('’',"'"), letter=key[0]
  if (!/^[a-z]$/.test(letter)) return null
  if (!DICTIONARY.has(letter)) {
    DICTIONARY.set(letter,fetch('./data/dict/'+letter+'.json').then(res=>res.ok?res.json():{}).catch(()=>({})))
  }
  return (await DICTIONARY.get(letter))[key] || null
}

const compact = s => s.replace(/[^\u3400-\u9fff]/g,'')
const glosses = s => s.split(/[^\u3400-\u9fff]+/).map(compact).filter(Boolean).sort((a,b)=>b.length-a.length)

function findExamples(word, meaning, bank) {
  const choices = examples[word] || []
  if (!meaning) return [...choices,...(bank[word] || [])]
  const terms = glosses(meaning)
  const curated = choices.filter(([s])=>s.split(' ').some(gloss=>terms.some(term=>term.includes(gloss) || gloss.includes(term))))
  return [...curated,...(bank[word] || []).filter(([, ,zh])=>terms.some(term=>term.length>1 && compact(zh).includes(term))) ]
}

async function openExamples(word, meaning) {
  const group=Math.floor((word.charCodeAt(0)-97)/4)
  const terms=glosses(meaning).filter(term=>term.length>1)
  if (!/^[a-z]+$/.test(word) || !terms.length) return []
  if (!EXAMPLE_CATALOG.has(group)) {
    EXAMPLE_CATALOG.set(group,fetch('./review-examples-'+group+'.json?v=2.1.0')
      .then(response=>response.ok?response.json():null).catch(()=>null))
  }
  const catalog=await EXAMPLE_CATALOG.get(group)
  return (catalog?.words[word] || []).map(index=>catalog.pairs[index])
    .filter(([,zh])=>terms.some(term=>compact(zh).includes(term)))
    .map(([en,zh])=>['',en,zh,'例句：Tatoeba · CC BY 2.0 FR'])
}

const ipa = value => (value || '').replaceAll("'",'ˈ').replaceAll(':','ː').replaceAll('ai','aɪ').replaceAll('ei','eɪ')

async function simpleExample(sample, word, common) {
  if (!sample) return null
  const tokens=new Set((sample[1].match(WORD)||[]).map(key=>key.toLowerCase().replaceAll('’',"'")))
  const difficult=[...tokens].filter(key=>key!==word && !common.has(key))
  if (difficult.length>1) return null
  const result={sentence:sample[1],translation:sample[2],difficult:'',credit:sample[3] || ''}
  if (!difficult.length) return result
  const key=difficult[0]
  const value=(await lookup(key))?.[1]?.[0]
  if (!value || !HAN.test(value)) return null
  return {...result,difficult:key+'　'+value.split(/[；;]/)[0]}
}

async function onDeviceExample(word,meaning) {
  const api = globalThis.LanguageModel
  if (!api) return null
  const options = {expectedInputs:[{type:'text',languages:['en','zh']}],expectedOutputs:[{type:'text',languages:['en','zh']}]}
  try {
    if (await api.availability(options)!=='available') return null
    const chat=await api.create(options)
    try {
      const answer=await chat.prompt('Write one natural short English example (max 11 words, very common vocabulary) using the word and intended meaning below. Output JSON only: {"en":"sentence","zh":"Chinese translation"}. Word: '+JSON.stringify(word)+'; intended Chinese meaning: '+JSON.stringify(meaning))
      const parsed=JSON.parse(answer.match(/\{[\s\S]*\}/)?.[0] || '{}')
      if (!parsed.en || !parsed.zh || !new RegExp('\\b'+word.replace(/[^a-zA-Z ]/g,'')+'\\b','i').test(parsed.en)) return null
      return ['',parsed.en,parsed.zh]
    } finally {chat.destroy()}
  } catch {return null}
}

export async function prepareVocabulary(input) {
  const [standard,bank] = await Promise.all([
    fetch('./data/workshop-gaokao.json').then(r=>r.ok?r.json():[]).catch(()=>[]),
    fetch('./data/workshop-examples.json').then(r=>r.ok?r.json():{}).catch(()=>({})),
  ])
  const common=new Set([...standard,...BASIC_FORMS])
  const output=[]
  for (const row of input) {
    const word=row.word.toLowerCase().replaceAll('’',"'")
    const dictionary=await lookup(word)
    const sense=row.meaning || (dictionary?.[1]?.[0] || '').replace(/^[\w. ]+\s+(?=[\u3400-\u9fff])/,'').split(/[，,;；]/)[0]
    const sampleChoices=findExamples(word,row.meaning || sense,bank)
    if (!row.meaning && !sampleChoices.length) sampleChoices.push(...findExamples(word,'',bank))
    let sample
    for (const choice of sampleChoices) {
      sample=await simpleExample(choice,word,common)
      if (sample) break
    }
    if (!sample) {
      for (const choice of await openExamples(word,sense)) {
        sample=await simpleExample(choice,word,common)
        if (sample) break
      }
    }
    sample ||= await simpleExample(await onDeviceExample(word,sense),word,common)
    output.push({word:row.word,ipa:ipa(dictionary?.[0]),meaning:sense,
      ...sample || {sentence:'',translation:'',difficult:''}})
  }
  return output
}

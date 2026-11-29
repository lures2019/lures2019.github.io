const sceneData=[
 ['雾桥草甸','苔石与晨雾',172],['碧潮洞窟','盐浪与回声',183],['琥珀观星台','旧拱与沙风',35],['极夜山口','极光与石碑',260],
 ['鲸歌渔港','海堤与潮汐',204],['赤岩幽谷','峡线与浅滩',17],['竹影长径','竹浪与古塔',105],['沉殿浅湾','海草与白石',172],
 ['玻璃温室','花房与雨声',122],['荒原城堡','古墙与风笛',69],['落雪村落','雪道与灯窗',208],['金砂绿洲','泉水与长影',43],
 ['弃置地铁','旧瓷与铁轨',197],['熔岩裂谷','玄岩与火光',12],['月照梯田','石渠与月光',72],['蒸汽栈桥','山涧与铁桥',151],
 ['萤林溶洞','菌光与矿脉',162],['灯塔海崖','北风与草甸',202],['冰峰天文台','雪脊与星野',227],['雨林石城','树冠与石壁',137]
]
export const SCENES = sceneData.map(([name,detail,hue],id)=>({id,name,detail,hue,rule:['recall','choices','echo','choices'][id%4]}))

const species=[
 ['荆藤','芽孢','荧菇','树螺','夜蕨','岩苔','露铃','腐木','绒苞','蔓节'],
 ['青蟹','礁龟','潮螅','海胆','章螺','盘贝','鳗影','水虻','扇鳍','雾鲼'],
 ['铜鸮','磁雀','铁蜓','蒸汽蜂','铆翼','齿轴兽','铜爪','链齿','锡甲','石英蛾'],
 ['灰猞','冰鼬','骨狐','棘貂','幽豹','夜狸','岩獾','雪貉','霜兔','峰狼'],
 ['砂蝎','蚁狮','岩蛛','盲蚰','金蜈','石螳','玻璃蛛','尘螨','灰蝉','镜蚁'],
 ['沙角','绿蜥','银蛇','夜蛟','雨蟒','沼蛙','伞尾','石龙','苔鳄','棘蜥'],
 ['星灵','藤妖','雾团','回声灵','晶灵','灯焰兽','云冠','小岩灵','跳晶','烟靥'],
 ['钟螺','沙面','石偶','伞骨','残像','石鼓兽','面紋兽','岩臂怪','影面','隧道精'],
 ['石鸦','冰隼','泥鸮','云蝠','海燕兽','缎翅','砂鹞','岩雀','枯翼','云鹤'],
 ['苔犀','岩鹿','荫麂','蹄角','松羊','石羚','星斑猪','铃麋','卷角牛','丘原象']
]
const traits=['冲锋','反击','伪装','再生','护甲','折光','雾障','回响','迅捷','屏障']
export const ENEMIES = species.flatMap((set, family)=>set.map((name,mark)=>({
  id:'m'+(family*10+mark),name,family,mark,trait:traits[(family+mark)%traits.length],hue:(family*38+mark*19)%360
})))
export const BOSSES=[
 {name:'潮汐领主',title:'潮汐护盾',family:1,mark:8,hue:178,rule:'每三题轮换攻击方向，护盾可用破甲符解除。',style:'tide'},
 {name:'黄铜星钟',title:'镜像回合',family:2,mark:3,hue:38,rule:'回声题会朗读英文，你可以反复听再作答。',style:'clock'},
 {name:'霜冠守门人',title:'霜雾幻影',family:3,mark:9,hue:215,rule:'阶段切换时出现备选义项，答错的词必须回来重试。',style:'frost'},
 {name:'熔心巨像',title:'灼热之核',family:7,mark:6,hue:14,rule:'错答会带来较强反击，护盾能挡住一次。',style:'ember'},
 {name:'极光织影者',title:'双环领域',family:8,mark:3,hue:277,rule:'四个场景轮换，同一个词会从正反方向各出现一次。',style:'aurora'}
]
export const ITEMS=[
 {id:'tonic',name:'星露药剂',icon:'✚',kind:'恢复',cost:8,detail:'回复 3 格生命。'},
 {id:'elixir',name:'生命原液',icon:'♥',kind:'恢复',cost:15,detail:'生命回满。'},
 {id:'shield',name:'潮汐护符',icon:'⬡',kind:'防御',cost:10,detail:'抵挡接下来两次反击。'},
 {id:'blink',name:'折光披风',icon:'◇',kind:'防御',cost:10,detail:'把当前题放到队尾，本回合免受反击。'},
 {id:'blade',name:'流星刃',icon:'✦',kind:'攻击',cost:12,detail:'下次正确作答触发暴击，获得 3 枚额外星币。'},
 {id:'rune',name:'破甲符',icon:'ϟ',kind:'攻击',cost:12,detail:'破除首领护盾，下两次正确作答各加 1 枚星币。'},
 {id:'hint',name:'微光提灯',icon:'☼',kind:'辅助',cost:7,detail:'显示答案开头。正确作答仍能推进战斗。'},
 {id:'compass',name:'航路罗盘',icon:'✥',kind:'探索',cost:20,detail:'解锁下一张可探索地图。'}
]
export const AVATARS=[
 {id:'ren',name:'砚舟',gender:'男生',cost:0,hue:189},{id:'lan',name:'棠岚',gender:'女生',cost:0,hue:350},
 {id:'yu',name:'雨岑',gender:'女生',cost:30,hue:78},{id:'han',name:'川衡',gender:'男生',cost:30,hue:204},
 {id:'mo',name:'墨林',gender:'女生',cost:42,hue:258},{id:'zhu',name:'闻竹',gender:'男生',cost:42,hue:138},
 {id:'ling',name:'银铃',gender:'女生',cost:55,hue:54},{id:'hei',name:'山砾',gender:'男生',cost:55,hue:19}
]
export const SKINS=[
 {id:'natural',name:'原野',cost:0,hue:0,detail:'杏色绒毛 · 小铜铃'},
 {id:'sea',name:'海玻璃',cost:25,hue:118,detail:'青瓷绒毛 · 水纹鳍饰'},
 {id:'ember',name:'云霞',cost:32,hue:307,detail:'烤栗色绒毛 · 红绸披巾'},
 {id:'glacier',name:'霜蓝',cost:42,hue:168,detail:'雾蓝绒毛 · 六瓣晶冠'},
 {id:'aurora',name:'极光',cost:60,hue:240,detail:'紫藤绒毛 · 星月发饰'}
]
export const PEOPLE=[
 {id:'keeper',name:'洛然',role:'兔耳向导',icon:'◈',lines:['地图上的每一处都能用复习打开。先带一小组生词出航。','去普通关时，一组词会从两个方向出现。先读一遍上下文再想答案。'],gift:'tonic'},
 {id:'smith',name:'闻野',role:'成年女船长',icon:'ϟ',lines:['护符能挡反击，流星刃会在答对时亮起。道具都可以在战斗中用。','拿不准时先用提灯。自己想出余下的字，才会留下印象。'],gift:'shield'},
 {id:'scribe',name:'苏禾',role:'档案馆小见习生',icon:'✿',lines:['做错的词会进入错词回顾。有多个中文答案时，可以在词义里用分号隔开。','每周首领收集本周加入生词本的词。正反两个方向都答对才算拿下一个词。'],gift:'hint'}
]
const mounts=[['骥马','♞','修长颈线与梳背鬃毛'],['潮鲲','♒','流线鱼身与分叉云鳍'],['九尾狐','✧','九条扇形尾与尖耳'],['玄角牛','◆','宽肩、硬蹄与弯月牛角'],['应龙','♨','盘旋龙身、长须与金爪'],['云鹿','♆','树枝状鹿角与轻蹄'],['金翎鹰','❖','分层翼羽、鹰喙与鹰爪'],['银纹巨蛇','✵','盘身、腹纹与分叉蛇信'],['玄武龟','⬡','六边形龟甲与铜护边'],['狻猊','☼','层叠狮鬃与厚爪']]
const mountPlaces=['松林','雪原','琥珀','北潮','熔岩','萤谷','星岭','竹湾','暗河','晨钟']
export const MOUNTS=mounts.flatMap(([kind,icon,model],family)=>mountPlaces.map((prefix,trail)=>({
 id:'ride-'+(family*10+trail),name:prefix+kind,icon,family,kind,model,hue:(family*26+trail*17)%360,
 cost:18+family*3+trail*2,detail:['出战获得 1 格盾','出战多 1 格生命','开局赠 1 次提示','每波首次答对获得 1 星币','帮助发现下一条航路'][family%5]
})))


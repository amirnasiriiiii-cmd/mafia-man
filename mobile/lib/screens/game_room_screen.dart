import 'dart:async';
import 'package:flutter/material.dart';
import '../services/iran_api_client.dart';

class GameRoomScreen extends StatefulWidget{
  const GameRoomScreen({super.key,required this.api,required this.roomcode,required this.userId,required this.onExit,this.initialRoom});
  final IranApiClient api;
  final String roomcode;
  final String userId;
  final Future<void> Function() onExit;
  final Map<String,dynamic>? initialRoom;
  @override
  State<GameRoomScreen> createState()=>_GameRoomScreenState();
}

class _GameRoomScreenState extends State<GameRoomScreen>{
  Map<String,dynamic> _room={};
  Map<String,dynamic>? _state;
  List<dynamic> _players=[];
  String? _myRole;
  String _target='';
  String _assistantTarget='';
  String _guessRole='citizen';
  String _gunnerAction='gunner_give';
  String? _error;
  final TextEditingController _chatController=TextEditingController();
  List<dynamic> _messages=[];
  bool _busy=false;
  bool _refreshing=false;
  Timer? _timer;
  int _secondsLeft=60;

  String get _phase=>(_room['currentphase']??_room['phase']??'lobby').toString();
  String get _hostId=>(_room['hostId']??'').toString();
  String get _assistantId=>(_room['assistantModeratorId']??'').toString();
  bool get _isHost=>_hostId.isNotEmpty&&_hostId==widget.userId;
  bool get _isModerator=>_isHost||(_assistantId.isNotEmpty&&_assistantId==widget.userId);
  String get _currentSpeakerName {
    final id=(_room['currentSpeakerId']??'').toString();
    for(final player in _players.whereType<Map>()){
      if(player['userId']?.toString()==id)return (player['PlayerName']??player['playerName']??'بازیکن').toString();
    }
    return 'در حال تعیین';
  }

  @override
  void initState(){
    super.initState();
    _room=widget.initialRoom??{};
    _refresh();
    _timer=Timer.periodic(const Duration(seconds:2),(_)=>_refresh());
  }

  @override
  void dispose(){_timer?.cancel();_chatController.dispose();super.dispose();}

  Future<void> _refresh({bool force=false}) async {
    if(!mounted||_refreshing||(_busy&&!force))return;
    _refreshing=true;
    try{
      final data=await widget.api.getState(widget.roomcode);
      if(!mounted)return;
      setState((){
        _state=data;
        _room=Map<String,dynamic>.from(data['room'] as Map? ?? {});
        _players=data['players'] as List? ?? [];
        if(_assistantTarget.isEmpty&&_room['assistantModeratorId']!=null)_assistantTarget=_room['assistantModeratorId'].toString();
        _myRole=data['myRole']?.toString();
        _error=null;
        _calculateTime();
      });
      await _loadChat();
      if(_target.isEmpty&&_players.isNotEmpty){
        final candidates=_players.whereType<Map>().where((p)=>p['userId']!=widget.userId&&p['isAlive']==true).toList();
        if(candidates.isNotEmpty)setState(()=>_target=candidates.first['userId'].toString());
      }
    }catch(e){if(mounted)setState(()=>_error=e.toString());}
    finally{_refreshing=false;}
  }

  Future<void> _loadChat() async {
    if(_room['status']!='waiting'&&_room['status']!='lobby')return;
    final result=await widget.api.listChat(widget.roomcode);
    if(!mounted)return;
    setState(()=>_messages=result['messages'] as List? ?? []);
  }

  Future<void> _sendChat() async {
    final message=_chatController.text.trim();
    if(message.isEmpty)return;
    await _run(()=>widget.api.sendChat(widget.roomcode,message));
    if(_error==null)_chatController.clear();
  }

  void _calculateTime(){
    final duration=(_room['phaseDuration'] as num? ?? 60).toInt();
    final started=DateTime.tryParse((_room['phaseStartedAt']??'').toString());
    if(_room['isPaused']==true){_secondsLeft=duration;}
    else if(started!=null){_secondsLeft=(duration-DateTime.now().difference(started).inSeconds).clamp(0,duration);}
    else{_secondsLeft=duration;}
  }

  Future<void> _run(Future<Map<String,dynamic>> Function() action) async {
    setState(()=>{_busy=true;_error=null;});
    try{
      final result=await action();
      if(mounted&&result['message']!=null)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(result['message'].toString())));
    }catch(e){if(mounted)setState(()=>_error=e.toString());}
    finally{if(mounted)setState(()=>_busy=false);}
    await _refresh(force:true);
  }

  Future<void> _nightAction() async {
    if(_target.isEmpty)return;
    String? ability;
    String? team;
    String? guess;
    final role=_myRole??'';
    if(role=='negotiator')ability='recruit';
    if(role=='nato'){ability='nato_guess';guess=_guessRole;}
    if(role=='gunner')ability=_gunnerAction;
    if(role=='nostradamus'){
      final checks=((_state?['nostradamus'] as Map?)?['checks'] as List? ?? []);
      if(checks.length<3){ability='nostradamus_check';}
      else{ability='nostradamus_choose';team='citizens';}
    }
    await _run(()=>widget.api.nightAction(widget.roomcode,targetUserId:_target,ability:ability,guessRole:guess,team:team));
  }

  Future<void> _chooseNostradamusTeam(String team) async {
    await _run(()=>widget.api.nightAction(widget.roomcode,targetUserId:'',ability:'nostradamus_choose',team:team));
  }

  Future<void> _leave() async {
    try{
      if(_isHost){await widget.api.game('discardUnjoinedRoom',{'roomcode':widget.roomcode});}
      else{await widget.api.game('leaveRoom',{'roomcode':widget.roomcode});}
      if(!mounted)return;
      Navigator.pop(context);
      await widget.onExit();
    }catch(e){if(mounted)setState(()=>_error=e.toString());}
  }

  @override
  Widget build(BuildContext context){
    final isLobby=_room['status']=='waiting'||_room['status']=='lobby';
    final alive=_players.whereType<Map>().where((p)=>p['isAlive']==true).toList();
    final ready=_players.whereType<Map>().where((p)=>p['isReady']==true).length;
    final allReady=_players.length>=4&&ready==_players.length;
    final special=_myRole=='nato';
    final nostradamusChecks=((_state?['nostradamus'] as Map?)?['checks'] as List? ?? []);
    return Scaffold(
      appBar:AppBar(title:Text(widget.roomcode),actions:[IconButton(onPressed:()=>_refresh(force:true),icon:const Icon(Icons.refresh))]),
      body:ListView(padding:const EdgeInsets.all(16),children:[
        Card(child:Padding(padding:const EdgeInsets.all(16),child:Column(children:[
          Text(_phase.toUpperCase(),style:const TextStyle(color:Color(0xFFE6C875),fontWeight:FontWeight.bold,fontSize:20)),
          const SizedBox(height:6),
          Text('$_secondsLeft ثانیه',style:const TextStyle(fontSize:26)),
          if(_myRole!=null)Text('نقش شما: $_myRole',style:const TextStyle(color:Color(0xFFE6C875))),
          if(_room['isPaused']==true)const Text('بازی متوقف است',style:TextStyle(color:Colors.orangeAccent)),
        ]))),
        if(_error!=null)Padding(padding:const EdgeInsets.symmetric(vertical:8),child:Text(_error!,style:const TextStyle(color:Colors.redAccent))),
        if(isLobby)...[
          Text('بازیکنان: ${_players.length} / ${_room['maxplayers']??_room['maxPlayers']??12}'),
          for(final p in _players.whereType<Map>())
            ListTile(title:Text((p['PlayerName']??p['playerName']??'بازیکن').toString()),subtitle:Text(p['isReady']==true?'آماده':'در انتظار آمادگی')),
          if(_isHost&&_players.isNotEmpty)...[
            DropdownButtonFormField<String>(
              initialValue:_assistantTarget.isEmpty?null:_assistantTarget,
              decoration:const InputDecoration(labelText:'انتخاب کمک‌گرداننده'),
              items:_players.whereType<Map>().map((p)=>DropdownMenuItem<String>(
                value:p['userId'].toString(),
                child:Text((p['PlayerName']??p['playerName']??'بازیکن').toString()),
              )).toList(),
              onChanged:(v)=>setState(()=>_assistantTarget=v??''),
            ),
            FilledButton(
              onPressed:_busy||_assistantTarget.isEmpty?null:()=>_run(()=>widget.api.game('setAssistantModerator',{'roomcode':widget.roomcode,'targetUserId':_assistantTarget})),
              child:const Text('ثبت کمک‌گرداننده'),
            ),
          ],
          if(!_isHost)FilledButton(onPressed:_busy?null:()=>_run(()=>widget.api.setReady(widget.roomcode,true)),child:const Text('اعلام آمادگی')),
          if(_isModerator)FilledButton(onPressed:_busy||!allReady?null:()=>_run(()=>widget.api.startGame(widget.roomcode)),child:const Text('شروع بازی')),
          const SizedBox(height:12),
          const Text('گفت‌وگوی لابی',style:TextStyle(color:Color(0xFFE6C875),fontWeight:FontWeight.bold)),
          for(final message in _messages.whereType<Map>())
            ListTile(
              dense:true,
              title:Text((message['senderName']??message['PlayerName']??'بازیکن').toString()),
              subtitle:Text((message['content']??message['message']??'').toString()),
            ),
          Row(children:[
            Expanded(child:TextField(controller:_chatController,decoration:const InputDecoration(hintText:'پیام لابی...'))),
            IconButton(onPressed:_busy?null:_sendChat,icon:const Icon(Icons.send,color:Color(0xFFE6C875))),
          ]),
        ]else if(_room['status']=='active')...[
          Text('بازیکنان زنده: ${alive.length}'),
          if(_phase=='discussion')Text('گوینده فعلی: $_currentSpeakerName',style:const TextStyle(color:Color(0xFFE6C875))),
          for(final p in _players.whereType<Map>())
            ListTile(
              selected:_target==p['userId'],
              title:Text((p['PlayerName']??p['playerName']??'بازیکن').toString()),
              subtitle:Text(p['isAlive']==true?'زنده':'حذف‌شده'),
              onTap:p['isAlive']==true?()=>setState(()=>_target=p['userId'].toString()):null,
            ),
          if(_phase=='night'&&_myRole!=null&&!_isHost)...[
            if(special)DropdownButtonFormField<String>(
              initialValue:_guessRole,decoration:const InputDecoration(labelText:'نقشی که حدس می‌زنی'),
              items:const ['godfather','mafia','independent','citizen','doctor','detective','negotiator','sniper','journalist','armored','nato','hostage_taker','commando','guard','gunner','recruited_mafia','jack','nostradamus']
                  .map((r)=>DropdownMenuItem(value:r,child:Text(r))).toList(),
              onChanged:(v)=>setState(()=>_guessRole=v??'citizen'),
            ),
            if(_myRole=='gunner')DropdownButtonFormField<String>(
              initialValue:_gunnerAction,decoration:const InputDecoration(labelText:'عملیات تفنگدار'),
              items:const [DropdownMenuItem(value:'gunner_give',child:Text('دادن اسلحه')),DropdownMenuItem(value:'gunner_shoot',child:Text('شلیک'))],
              onChanged:(v)=>setState(()=>_gunnerAction=v??'gunner_give'),
            ),
            if(_myRole=='nostradamus'&&nostradamusChecks.length>=3)...[
              FilledButton(onPressed:_busy?null:()=>_chooseNostradamusTeam('citizens'),child:const Text('انتخاب تیم شهروندان')),
              FilledButton(onPressed:_busy?null:()=>_chooseNostradamusTeam('mafia'),child:const Text('انتخاب تیم مافیا')),
            ]else FilledButton(onPressed:_busy||_target.isEmpty?null:_nightAction,child:const Text('ثبت عملیات شب')),
          ],
          if(_phase=='voting'&&!_isHost)FilledButton(onPressed:_busy||_target.isEmpty?null:()=>_run(()=>widget.api.submitVote(widget.roomcode,_target)),child:const Text('ثبت رأی')),
          if(_phase=='finalVoting'&&!_isHost)FilledButton(onPressed:_busy?null:()=>_run(()=>widget.api.submitFinalVote(widget.roomcode)),child:const Text('ثبت رأی نهایی')),
          if(_isModerator)...[
            FilledButton(onPressed:_busy?null:()=>_run(()=>widget.api.advancePhase(widget.roomcode)),child:const Text('انتقال مرحله')),
            OutlinedButton(onPressed:_busy?null:()=>_run(()=>widget.api.pauseGame(widget.roomcode,_room['isPaused']!=true)),child:Text(_room['isPaused']==true?'ادامه بازی':'توقف بازی')),
          ],
        ]else if(_room['status']=='finished')Text('برنده: ${_room['winner']??'نامشخص'}',style:const TextStyle(color:Color(0xFFE6C875))),
        const SizedBox(height:20),
        OutlinedButton.icon(onPressed:_leave,icon:const Icon(Icons.exit_to_app),label:const Text('خروج از اتاق')),
      ]),
    );
  }
}

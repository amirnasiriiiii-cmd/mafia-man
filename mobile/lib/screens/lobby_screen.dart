import 'package:flutter/material.dart';
import '../services/iran_api_client.dart';
import 'game_room_screen.dart';

class LobbyScreen extends StatefulWidget {
  const LobbyScreen({super.key,required this.api,required this.user,required this.onLogout});
  final IranApiClient api;
  final Map<String,dynamic> user;
  final Future<void> Function() onLogout;
  @override
  State<LobbyScreen> createState()=>_LobbyScreenState();
}

class _LobbyScreenState extends State<LobbyScreen> {
  List<dynamic> _rooms=[];
  bool _loading=true;
  String _mode='friendly';
  String? _error;
  int _coins=0;
  String get _displayName => (widget.user['display_name']??widget.user['name']??widget.user['username']??'بازیکن').toString();
  String get _userId => (widget.user['id']??widget.user['\$id']??widget.user['userId']??'').toString();

  @override
  void initState(){super.initState();_refresh();}

  Future<void> _refresh() async {
    setState(()=>_loading=true);
    try{
      final results=await Future.wait([widget.api.getPublicRooms(_mode),widget.api.social('getMyProfile')]);
      final rooms=results[0]['rooms'];
      final wallet=results[1]['wallet'];
      if(!mounted)return;
      setState((){
        _rooms=rooms is List?rooms:[];
        _coins=wallet is Map?(wallet['balance'] as num? ?? 0).toInt():0;
        _error=null;
      });
    }catch(e){if(mounted)setState(()=>_error=e.toString());}
    finally{if(mounted)setState(()=>_loading=false);}
  }

  Future<void> _createRoom() async {
    var scenario='classic';
    var roomType=_mode;
    final options=await showDialog<Map<String,String>>(context:context,builder:(context)=>StatefulBuilder(
      builder:(context,setDialog)=>AlertDialog(
        backgroundColor:const Color(0xFF17130D),
        title:const Text('ساخت اتاق',style:TextStyle(color:Color(0xFFE6C875))),
        content:Column(mainAxisSize:MainAxisSize.min,children:[
          DropdownButtonFormField<String>(
            initialValue:roomType,
            decoration:const InputDecoration(labelText:'نوع لابی'),
            items:const [DropdownMenuItem(value:'friendly',child:Text('دوستانه')),DropdownMenuItem(value:'professional',child:Text('حرفه‌ای'))],
            onChanged:(v)=>setDialog(()=>roomType=v??'friendly'),
          ),
          const SizedBox(height:12),
          DropdownButtonFormField<String>(
            initialValue:scenario,
            decoration:const InputDecoration(labelText:'سناریو'),
            items:const [
              DropdownMenuItem(value:'classic',child:Text('کلاسیک')),
              DropdownMenuItem(value:'commando',child:Text('تکاور')),
              DropdownMenuItem(value:'negotiation',child:Text('مذاکره')),
              DropdownMenuItem(value:'shadow_family',child:Text('خانواده سایه')),
              DropdownMenuItem(value:'blood_contract',child:Text('قرارداد خون')),
              DropdownMenuItem(value:'blackout',child:Text('خاموشی')),
              DropdownMenuItem(value:'double_agent',child:Text('مامور دوگانه')),
              DropdownMenuItem(value:'jack',child:Text('جک')),
              DropdownMenuItem(value:'nostradamus',child:Text('نوستراداموس')),
            ],
            onChanged:(v)=>setDialog(()=>scenario=v??'classic'),
          ),
          const SizedBox(height:10),
          Text(scenario=='classic'?'ظرفیت: ۱۲ بازیکن':'ظرفیت: دقیقاً ۱۰ بازیکن',style:const TextStyle(color:Colors.white60)),
        ]),
        actions:[
          TextButton(onPressed:()=>Navigator.pop(context),child:const Text('انصراف')),
          FilledButton(onPressed:()=>Navigator.pop(context,{'scenario':scenario,'roomType':roomType}),child:const Text('ساخت')),
        ],
      ),
    ));
    if(options==null||!mounted)return;
    try{
      final created=await widget.api.createRoom(
        roomType:options['roomType']!,
        scenario:options['scenario']!,
        maxPlayers:options['scenario']=='classic'?12:10,
      );
      await _openRoom(created['roomcode'].toString());
    }catch(e){_showError(e);}
  }

  Future<void> _joinByCode() async {
    final controller=TextEditingController();
    final code=await showDialog<String>(context:context,builder:(context)=>AlertDialog(
      backgroundColor:const Color(0xFF17130D),
      title:const Text('ورود با کد اتاق'),
      content:TextField(controller:controller,textCapitalization:TextCapitalization.characters,decoration:const InputDecoration(hintText:'F-XXXXXX')),
      actions:[
        TextButton(onPressed:()=>Navigator.pop(context),child:const Text('انصراف')),
        FilledButton(onPressed:()=>Navigator.pop(context,controller.text.trim()),child:const Text('ادامه')),
      ],
    ));
    controller.dispose();
    if(code==null||code.isEmpty||!mounted)return;
    await _openRoom(code.toUpperCase());
  }

  Future<void> _openRoom(String roomcode) async {
    var password='';
    if(roomcode.startsWith('R-')){
      final controller=TextEditingController();
      final value=await showDialog<String>(context:context,builder:(context)=>AlertDialog(
        backgroundColor:const Color(0xFF17130D),
        title:const Text('رمز اتاق خصوصی'),
        content:TextField(controller:controller,obscureText:true),
        actions:[
          TextButton(onPressed:()=>Navigator.pop(context),child:const Text('انصراف')),
          FilledButton(onPressed:()=>Navigator.pop(context,controller.text),child:const Text('ورود')),
        ],
      ));
      controller.dispose();
      if(value==null)return;
      password=value;
    }
    try{
      final joined=await widget.api.social('ensureRoomPlayer',{
        'roomcode':roomcode,
        'PlayerName':_displayName,
        if(password.isNotEmpty)'password':password,
      });
      if(!mounted)return;
      await Navigator.of(context).push(MaterialPageRoute(builder:(_)=>GameRoomScreen(
        api:widget.api,roomcode:roomcode,userId:_userId,
        initialRoom:joined['room'] is Map?Map<String,dynamic>.from(joined['room'] as Map):null,
        onExit:_refresh,
      )));
      await _refresh();
    }catch(e){_showError(e);}
  }

  void _showError(Object error){
    if(!mounted)return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(error.toString()),backgroundColor:Colors.red.shade900));
  }

  @override
  Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(
      title:const Text('MAFIA MAN'),
      actions:[
        Center(child:Text('$_coins 🪙',style:const TextStyle(color:Color(0xFFE6C875)))),
        IconButton(onPressed:_refresh,icon:const Icon(Icons.refresh)),
        IconButton(onPressed:widget.onLogout,icon:const Icon(Icons.logout)),
      ],
    ),
    floatingActionButton:FloatingActionButton.extended(
      backgroundColor:const Color(0xFFD6AE55),foregroundColor:Colors.black,
      onPressed:_createRoom,icon:const Icon(Icons.add),label:const Text('ساخت اتاق'),
    ),
    body:RefreshIndicator(
      onRefresh:_refresh,
      child:ListView(padding:const EdgeInsets.all(16),children:[
        Text('خوش آمدی، $_displayName',style:const TextStyle(fontSize:20,fontWeight:FontWeight.bold,color:Color(0xFFE6C875))),
        const SizedBox(height:16),
        SegmentedButton<String>(
          segments:const [ButtonSegment(value:'friendly',label:Text('دوستانه')),ButtonSegment(value:'professional',label:Text('حرفه‌ای'))],
          selected:{_mode},
          onSelectionChanged:(v){setState(()=>_mode=v.first);_refresh();},
        ),
        const SizedBox(height:12),
        OutlinedButton.icon(onPressed:_joinByCode,icon:const Icon(Icons.key),label:const Text('ورود با کد اتاق')),
        const SizedBox(height:16),
        if(_loading)const Center(child:Padding(padding:EdgeInsets.all(28),child:CircularProgressIndicator(color:Color(0xFFD6AE55)))),
        if(_error!=null)Text(_error!,style:const TextStyle(color:Colors.redAccent)),
        if(!_loading&&_rooms.isEmpty)const Padding(padding:EdgeInsets.all(28),child:Center(child:Text('هنوز اتاقی در این لابی ساخته نشده است.',style:TextStyle(color:Colors.white60)))),
        for(final item in _rooms)
          if(item is Map&&item['room'] is Map)
            _RoomCard(item:Map<String,dynamic>.from(item),onJoin:()=>_openRoom(((item['room'] as Map)['roomcode']).toString())),
      ]),
    ),
  );
}

class _RoomCard extends StatelessWidget{
  const _RoomCard({required this.item,required this.onJoin});
  final Map<String,dynamic> item;
  final VoidCallback onJoin;
  @override
  Widget build(BuildContext context){
    final room=Map<String,dynamic>.from(item['room'] as Map);
    final count=(item['playerCount'] as num? ?? 0).toInt();
    return Card(
      margin:const EdgeInsets.only(bottom:12),
      child:ListTile(
        title:Text('${room['roomcode']} • ${room['scenario']}',style:const TextStyle(color:Color(0xFFE6C875))),
        subtitle:Text('${item['hostName']??'گرداننده'}  |  $count / ${room['maxplayers']} بازیکن'),
        trailing:IconButton(onPressed:onJoin,icon:const Icon(Icons.login,color:Color(0xFFD6AE55))),
      ),
    );
  }
}

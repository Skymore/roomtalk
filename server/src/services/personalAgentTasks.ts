import { randomUUID } from 'node:crypto';
import { RoomStore, PersonalAgentGoalConflictError, PersonalAgentRoundInput, PersonalAgentTaskControlError } from '../repositories/store';
import { PersonalAgentInputRequest, PersonalAgentNotification, Message, Room, RoomAgentTurn } from '../types';
import { z } from 'openmuse-zod';
import { analyzeSpending } from './personalAgentFinance';
import { PersonalAgentTrackingService,personalWatchMetadata } from './personalAgentTracking';
import {personalBrowserMetadata} from './personalAgentBrowser';
import {personalFileMetadata} from './personalAgentFiles';
import { PersonalAgentGoogleService } from './personalAgentGoogle';
import { AI_MODEL_ACCESS_ERRORS } from './accountEntitlements';
const delegationSchema=z.object({
  kind:z.enum(['plan','document','finance','agent']).default('agent'),
  title:z.string().trim().min(1).max(160).optional(),goalId:z.string().min(1).max(100).optional(),
  // ISO permits year zero, but PostgreSQL rejects it as an invalid timestamp.
  expectedGoalUpdatedAt:z.iso.datetime({precision:3}).refine(value=>!value.startsWith('0000-'),'Invalid goal version').optional(),
  prompt:z.string().trim().min(1).max(12000),
  input:z.object({csv:z.string().max(500000).optional(),messageId:z.string().max(1024).optional()}).default({}),
});
export type PersonalAgentDelegation = z.infer<typeof delegationSchema>;
export const PERSONAL_TASK_API_PATH='/api/code-agent/room-context/personal-task';
export class PersonalAgentTaskError extends Error { constructor(message:string,readonly statusCode:number){super(message);} }
const metadata = ({ clientId: _owner, continuationPending: _pending, savedAnswerCount: _count, ...request }: PersonalAgentRoundInput) => request;
const activeTurnId = (room: Room, latest?: RoomAgentTurn) => latest && (latest.status === 'running' || latest.status === 'complete'
  || (latest.status === 'cancelled' && room.personalAgentResumedTurnId === latest.id)) ? latest.id : undefined;
const queueIssues = new Map<string, 'unavailable' | 'limit' | 'credits' | 'membership'>([
  [AI_MODEL_ACCESS_ERRORS.unavailable, 'unavailable'],
  [AI_MODEL_ACCESS_ERRORS.entitlementUnavailable, 'unavailable'],
  [AI_MODEL_ACCESS_ERRORS.limit, 'limit'],
  [AI_MODEL_ACCESS_ERRORS.credits, 'credits'],
  [AI_MODEL_ACCESS_ERRORS.membership, 'membership'],
]);
export class PersonalAgentTaskService {
  constructor(private readonly store:RoomStore,private readonly continuation?:{create:(clientId:string,roomId:string,content:string)=>Message;wake:(room:Room)=>Promise<void>;onNotification?:(notice:PersonalAgentNotification)=>Promise<void>;interrupt?:(roomId:string,clientId:string,turnId:string)=>Promise<unknown>;delegate?:(clientId:string,input:PersonalAgentDelegation)=>Promise<{room:Room}>;google?:Pick<PersonalAgentGoogleService,'message'>;tracking?:Pick<PersonalAgentTrackingService,'controlWatch'>}){}
  private async room(clientId:string,roomId:string){
    const room=await this.store.readRoomByIdStrict!(roomId);
    if(!room || room.creatorId!==clientId || room.personalAgentOwnerId!==clientId)throw new PersonalAgentTaskError('Task not found',404);
    return room;
  }
  async list(clientId:string){
    const rooms=await this.store.readPersonalAgentRooms!(clientId);
    return {tasks:rooms.filter(room=>room.personalAgentTaskKind || room.personalAgentGoalId)};
  }
  async delegate(clientId:string,input:unknown){
    if(!this.continuation?.delegate)throw new PersonalAgentTaskError('Task execution is unavailable',503);
    const value=delegationSchema.parse(input);
    // Older tools supply only the goal id. Capture its version before preparing
    // the task, especially before waiting for document metadata.
    if(value.goalId && value.expectedGoalUpdatedAt===undefined){
      const version=await this.store.readPersonalAgentGoalVersion!(clientId,value.goalId);
      if(!version)throw new PersonalAgentGoalConflictError('Goal not found or changed. Refresh before planning.');
      value.expectedGoalUpdatedAt=version;
    }
    if(value.kind==='finance'){
      if(!value.input.csv)throw new RangeError('Choose transaction CSV');
      try{analyzeSpending(value.input.csv);}catch(error){throw new RangeError(error instanceof Error?error.message:'Invalid transaction CSV');}
    }
    if(value.kind==='document'){
      if(!value.input.messageId)throw new RangeError('Choose the email with the PDF');
      if(!this.continuation.google)throw new PersonalAgentTaskError('Google is unavailable',503);
      const message=(await this.continuation.google.message(clientId,value.input.messageId)).mail;
      if(!message.attachments.length)throw new RangeError('Choose an email with a PDF attachment');
    }
    return this.continuation.delegate(clientId,value);
  }
  private async openTask(clientId:string,roomId:string,beforeMessageId:unknown,requestId:unknown){
    if(beforeMessageId!==undefined && (typeof beforeMessageId!=='string' || !beforeMessageId.trim() || beforeMessageId.length>100))throw new RangeError('Invalid task history page');
    if(requestId!==undefined && (typeof requestId!=='string' || !requestId.trim() || requestId.length>100))throw new RangeError('Invalid input request id');
    const room=await this.room(clientId,roomId);
    const watch=(await this.store.readPersonalAgentWatches!(clientId,{roomId,limit:1})).watches[0];
    if(watch && requestId)throw new PersonalAgentTaskError('Input request not found',404);
    return {room,watch,beforeMessageId,requestId};
  }
  async history(clientId:string,roomId:string,before:unknown,questionId?:unknown){
    if(before===undefined)throw new RangeError('Invalid task history page');
    const {room,watch,beforeMessageId,requestId}=await this.openTask(clientId,roomId,before,questionId);
    if(watch)return {messages:[],hasMore:false};
    if(requestId){
      const request=await this.store.readPersonalAgentInputRequest!(clientId,roomId,requestId);
      if(!request)throw new PersonalAgentTaskError('Input request not found',404);
      if(!request.answeredAt){
        const [latest]=await this.store.readPersonalAgentTaskTurns!(roomId,true);
        if(request.turnId!==activeTurnId(room,latest))throw new PersonalAgentTaskError('Input request not found',404);
      }
    }
    return this.store.readPersonalAgentTaskMessages!(roomId,beforeMessageId);
  }
  async answers(clientId:string,roomId:string,beforeAnswerId?:unknown){
    if(beforeAnswerId!==undefined && (typeof beforeAnswerId!=='string' || !beforeAnswerId.trim() || beforeAnswerId.length>100))throw new RangeError('Invalid answer page');
    const {watch}=await this.openTask(clientId,roomId,undefined,undefined);
    const page=watch ? (beforeAnswerId ? null : {answers:[],total:0,hasMore:false})
      : await this.store.readPersonalAgentAnswers!(clientId,roomId,beforeAnswerId);
    if(!page)throw new PersonalAgentTaskError('Task answers changed',409);
    return page;
  }
  async detail(clientId:string,roomId:string,before?:unknown,questionId?:unknown){
    const {room,watch,beforeMessageId,requestId}=await this.openTask(clientId,roomId,before,questionId);
    if(watch){
      room.personalAgentTaskKind='monitor';
      room.personalAgentTaskStatus=watch.status==='active'?'scheduled':watch.status==='paused'?'paused':'cancelled';
      room.personalAgentTaskSummary=watch.error || watch.lastText?.slice(0,1000);
      return {room,canRetry:false,task:{kind:'monitor' as const,prompt:`Watch ${watch.url}. ${watch.condition==='change'?'Notify me when it changes.':watch.condition==='contains'?`Notify me when it contains “${watch.value}”.`:`Notify me when the price is below $${watch.value}.`}`},watch:personalWatchMetadata(watch),turns:[],messages:[],requests:[],actions:[],files:[],fileTotal:0,browsers:[],hasMore:false};
    }
    const [turns,page,requests,task,actions,roomArtifacts]=await Promise.all([
      this.store.readPersonalAgentTaskTurns!(roomId),
      this.store.readPersonalAgentTaskMessages!(roomId,beforeMessageId),
      this.store.readPersonalAgentInputRequests!(clientId,roomId),
      this.store.readPersonalAgentTask?.(clientId,roomId),
      this.store.readPersonalAgentTaskReviews!(clientId,roomId),
      requestId ? null : Promise.all([
        this.store.readPersonalAgentFiles!(clientId,{roomId,limit:100}),
        this.store.readPersonalAgentTaskBrowsers!(clientId,roomId),
      ]),
    ]);
    const latest = turns.at(-1);
    const validTurn = activeTurnId(room,latest);
    const visible = (request: PersonalAgentInputRequest) => request.answeredAt || validTurn === request.turnId;
    const currentRequests = requests.filter(visible);
    let artifacts = roomArtifacts;
    if (requestId) {
      let selected = currentRequests.find(request => request.id === requestId);
      if (!selected) {
        const exact = await this.store.readPersonalAgentInputRequest!(clientId, roomId, requestId);
        if (!exact || !visible(exact)) throw new PersonalAgentTaskError('Input request not found', 404);
        currentRequests.unshift(exact);
        selected = exact;
      }
      artifacts = await Promise.all([
        selected.fileId ? this.store.readPersonalAgentFiles!(clientId,{roomId,id:selected.fileId,limit:1}) : {files:[],total:0},
        this.store.readPersonalAgentTaskBrowsers!(clientId,roomId,selected.turnId),
      ]);
    }
    const [files,sessions] = artifacts!;
    const browsers=sessions.map(personalBrowserMetadata);
    const plan=latest && page.messages.filter(message=>message.turnId===latest.id && message.toolName==='update_plan' && Array.isArray(message.toolArgs?.plan)).at(-1)?.toolArgs?.plan;
    if(plan)room.personalAgentTaskPlan=plan as Room['personalAgentTaskPlan'];
    const queue = page.messages.flatMap(({codeAgentQueuedInput: input}) => input && input.state !== 'started' ? [input] : []);
    const queued = queue.some(input => input.state === 'queued' || input.state === 'starting');
    const reviews=actions.filter(action=>action.data.sourceRoomId===roomId && action.data.sourceTurnId===latest?.id);
    const awaiting=reviews.some(action=>action.data.status==='awaiting_review' &&
      (action.data.expiresAt == null || Date.parse(String(action.data.expiresAt))>Date.now()));
    const executing=reviews.some(action=>action.data.status==='executing');
    const failedReview = reviews.some(action => ['denied', 'failed', 'expired', 'outcome_unknown'].includes(String(action.data.status)));
    const pendingOutcome = currentRequests.some(item => item.turnId === latest?.id && item.continuationPending)
      || reviews.some(action => !action.data.taskContinuationMessageId && !action.data.taskOutcomeRecorded);
    if(room.personalAgentTaskControl)room.personalAgentTaskStatus=room.personalAgentTaskControl;
    else if(latest?.status==='running')room.personalAgentTaskStatus='running';
    else if(currentRequests.some(request=>!request.answeredAt))room.personalAgentTaskStatus='waiting_input';
    else if(validTurn && (awaiting || executing)) {
      room.personalAgentTaskStatus='waiting_review';
      if (!awaiting) room.personalAgentActionExecuting = true;
    }
    else if(queued)room.personalAgentTaskStatus='queued';
    else if(latest?.status==='error' || (latest?.status==='cancelled' && room.personalAgentResumedTurnId!==latest.id))room.personalAgentTaskStatus=latest.status;
    else if(failedReview)room.personalAgentTaskStatus='error';
    else if(pendingOutcome)room.personalAgentTaskStatus='queued';
    else room.personalAgentTaskStatus=latest?.status || (task || room.personalAgentGoalId ? 'queued' : undefined);
    const canRetry = room.personalAgentTaskStatus === 'error' && !reviews.length;
    // As in personalAgentQueueState, a continuation takes precedence over regular inputs.
    const head = queue.find(input => input.personalAgentContinuation) ?? queue[0];
    const queueIssue = !beforeMessageId && room.personalAgentTaskStatus === 'queued' && !pendingOutcome
      && head?.state === 'queued' && head.lastError ? queueIssues.get(head.lastError) : undefined;
    const savedAnswerCount=requests[0]?.savedAnswerCount ?? 0;
    return {room,canRetry,...(queueIssue ? {queueIssue} : {}),...(requestId ? {} : {savedAnswerCount}),task,turns,files:files.files.map(personalFileMetadata),fileTotal:files.total,browsers,messages:page.messages,hasMore:page.hasMore,requests:currentRequests.map(metadata),actions:actions.filter(action=>action.data.sourceRoomId===roomId).map(action=>({...action.data,updatedAt:action.updatedAt}))};
  }
  async control(clientId:string,roomId:string,input:Record<string,unknown>){
    const action=input.action;
    if(action!=='pause' && action!=='resume' && action!=='cancel' && action!=='retry')throw new RangeError('Choose pause, resume, cancel or retry');
    await this.room(clientId,roomId);
    const watch=(await this.store.readPersonalAgentWatches!(clientId,{roomId,limit:1})).watches[0];
    if(watch){
      if(!this.continuation?.tracking)throw new PersonalAgentTaskError('Tracking is unavailable',503);
      if(action==='retry')throw new RangeError('Resume paused tracking to continue');
      await this.continuation.tracking.controlWatch(clientId,watch,{
        action: action === 'cancel' ? 'stop' : action,
        expectedControlVersion: input.expectedControlVersion,
        expectedUpdatedAt: input.expectedUpdatedAt,
      });
      return {room:(await this.detail(clientId,roomId)).room};
    }
    if(!this.continuation)throw new PersonalAgentTaskError('Task control is unavailable',503);
    const message=this.continuation.create(clientId,roomId,action==='retry'?'Retry this task using the saved task input and progress.':'Resume this task using the saved task input and progress.');
    let result;
    try{result=await this.store.controlPersonalAgentTask!(clientId,roomId,action,message);}catch(error){if(error instanceof PersonalAgentTaskControlError)throw new PersonalAgentTaskError(error.message,409);throw error;}
    const {room,interruptTurnId}=result;
    if(interruptTurnId)await this.continuation.interrupt?.(roomId,clientId,interruptTurnId);
    if((action==='resume' || action==='retry') && room.personalAgentTaskControl!=='error')await this.continuation.wake(room);
    return {room};
  }
  async request(source:{clientId:string;roomId:string;turnId:string},input:Record<string,unknown>){
    await this.room(source.clientId,source.roomId);
    if(typeof input.question!=='string' || !input.question.trim() || input.question.length>4000)throw new RangeError('Provide the question needed to continue');
    let fields: PersonalAgentInputRequest['fields']=[];
    if(input.fileId!==undefined){
      if(typeof input.fileId!=='string')throw new RangeError('Invalid PDF id');
      const file=(await this.store.readPersonalAgentFiles!(source.clientId,{id:input.fileId,limit:1})).files[0];
      if(!file)throw new PersonalAgentTaskError('PDF not found',404);
      if(!Array.isArray(input.fields) || input.fields.length>100 || input.fields.some(name=>typeof name!=='string'))throw new RangeError('Provide the actual missing PDF field names');
      fields=input.fields.map(name=>{
        const field=file.fields.find(field=>field.name===name);
        if(!field || field.type==='unsupported')throw new RangeError('Choose supported fields from the actual PDF');
        return {name:field.name,type:field.type};
      });
    }
    const request:PersonalAgentInputRequest={...source,id:randomUUID(),question:input.question.trim(),fields,fileId:input.fileId as string|undefined,createdAt:new Date().toISOString()};
    const saved=await this.store.savePersonalAgentInputRequest!(request);
    if(!saved)throw new PersonalAgentTaskError('This agent turn ended',409);
    return {request:metadata(saved),status:'waiting_input'};
  }
  async answer(clientId:string,roomId:string,id:string,input:Record<string,unknown>){
    await this.room(clientId,roomId);
    const request=await this.store.readPersonalAgentInputRequest!(clientId,roomId,id);
    if(!request)throw new PersonalAgentTaskError('Input request not found',404);
    if (request.answeredAt) return { request: metadata(request) };
    const text=input.text ?? '',fields=input.fields ?? {};
    if(typeof text!=='string' || text.length>16000 || !fields || typeof fields!=='object' || Array.isArray(fields))throw new RangeError('Invalid input answer');
    const values=fields as Record<string,unknown>;
    if(Object.keys(values).some(name=>!request.fields.some(field=>field.name===name)))throw new RangeError('Unknown requested field');
    for(const field of request.fields)if(field.type==='checkbox' ? typeof values[field.name]!=='boolean' : typeof values[field.name]!=='string' || !(values[field.name] as string).trim() || (values[field.name] as string).length>10000)throw new RangeError(`Provide ${field.name}`);
    if(!request.fields.length && !text.trim())throw new RangeError('Provide your answer');

    if(!this.continuation)throw new PersonalAgentTaskError('Task continuation is unavailable',503);
    const message=this.continuation.create(clientId,roomId,'');
    const saved=await this.store.answerPersonalAgentInputRequest!(clientId,id,{text,fields:values as Record<string,string|boolean>},message)
      .catch(error => {
        if (error instanceof PersonalAgentTaskControlError) throw new PersonalAgentTaskError(error.message,409);
        throw error;
      });
    if(!saved)throw new PersonalAgentTaskError('This input request changed',409);
    if (saved.outcome && 'room' in saved.outcome) await this.continuation.wake(saved.outcome.room);
    if (saved.outcome && 'notification' in saved.outcome) await this.continuation.onNotification?.(saved.outcome.notification);
    return {request:metadata(saved.request)};
  }
}

"""Scientific invariants; no dataset change, no formal model training.

Run after environment setup. These fixtures are separate from accuracy runs.
"""
import copy
import json
import tempfile
import unittest
import contextlib
import io
import argparse
import os
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image
import torch

import experiment as c
import analysis_outputs as a


def fixture():
    records = []
    for i, light in enumerate(["day"]*6+["night"]*4):
        records.append({"id": i+1, "name": str(i)+".png", "image": str(i)+".png", "width": 80, "height": 40,
                        "light": light, "split": "train", "boxes": [[i % 5, 5., 5., 25., 25.]] if i % 3 else []})
    protocol = {"epochs": 4, "size": 96, "augment": {"day_amplitude": .1, "night_amplitude": .05, "fraction": .5},
                "evaluation": {"conf_min": .001, "stored_candidates": 300, "coco_maxDets": [1,10,100],
                               "match_iou": .5, "threshold_grid": [0., .5, .9, 1.]}}
    return records, protocol


class Invariants(unittest.TestCase):
    def test_paired_epoch0_cache_restores_exact_weights_and_rng(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(torch.cuda,'is_available',return_value=False):
            c.seed_all(42)
            adapter=argparse.Namespace(model=torch.nn.Linear(2,2),load_report={})
            expected=c.tensor_hash(adapter.model)
            c.paired_initial_state(adapter,Path(tmp),'fixture',42,'fixture-study')
            next_random=torch.rand(4)
            c.seed_all(999)
            fresh=argparse.Namespace(model=torch.nn.Linear(2,2),load_report={})
            actual=c.paired_initial_state(fresh,Path(tmp),'fixture',42,'fixture-study')
            self.assertEqual(actual,expected);self.assertEqual(c.tensor_hash(fresh.model),expected)
            self.assertTrue(torch.equal(torch.rand(4),next_random))

    def test_paired_reference_mismatch_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(torch.cuda,'is_available',return_value=False):
            path=Path(tmp)/'initializations/fixture_seed42.json'
            c.write_json(path,{'tensor_sha256':'0'*64})
            before=path.read_bytes()
            adapter=argparse.Namespace(model=torch.nn.Linear(2,2),load_report={})
            with self.assertRaises(ValueError):c.paired_initial_state(adapter,Path(tmp),'fixture',42,'fixture-study')
            self.assertEqual(path.read_bytes(),before)
            self.assertEqual(len(list((path.parent/'mismatches').glob('*.json'))),1)

    def test_paired_epoch0_cache_corruption_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(torch.cuda,'is_available',return_value=False):
            adapter=argparse.Namespace(model=torch.nn.Linear(2,2),load_report={})
            c.paired_initial_state(adapter,Path(tmp),'fixture',42,'fixture-study')
            path=Path(tmp)/'initializations/fixture_seed42_initial.pt'
            with path.open('ab') as stream:stream.write(b'corrupt')
            with self.assertRaises(ValueError):c.paired_initial_state(adapter,Path(tmp),'fixture',42,'fixture-study')

    @contextlib.contextmanager
    def profile_cpu_fixture(self):
        # Execute the actual profile control flow with synthetic CPU data;
        # no detector, CUDA allocation, dataset or performance claim is involved.
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
            work=Path(tmp);name='rtdetr_l'
            spec={'microbatch':1,'eval_batch':1,'workers':0,'val_workers':0,'cpu_threads':1,'ram_cache':False,'lr':.01}
            p={'models':{name:spec},'size':1,'target_batch':1,'amp':True,'loss_schedule_epochs':100,
               'clip_grad':10.,'warmup_epochs':3,'min_lr_ratio':.01,'early_stop':{'enabled':True},
               'runtime':{'profile_budget_fraction':.9},'loader':{'prefetch_factor':1}}
            records=[{'split':'train','width':1,'height':1},{'split':'train','width':1,'height':1}]
            data={'records':records,'fingerprint':'synthetic'}
            c.write_json(work/'assets/assets.json',{})
            (work/'augmentation/seed42').mkdir(parents=True)
            c.save_npz(work/'augmentation/seed42/schedule.npz',order=np.array([[0,1],[1,0]]))
            args=argparse.Namespace(work=tmp,models=[name],device='cuda:0',stage='batch',warmup_updates=3,
                measure_updates=2,repeats=1,recheck_top=1,min_seconds=0.,ram_cache='off',microbatches=[1],
                worker_counts=[0],cpu_threads=[1],eval_batches=[1],apply=True,batch_workers='zero',resume_latest=False)
            limits={'effective_cpus':24,'available_ram_bytes':100*1024**3,'shm_free_bytes':None}
            stack.enter_context(patch.object(c,'load_work',return_value=(work,p,data,work)))
            stack.enter_context(patch.object(c,'setup_device',return_value=argparse.Namespace(type='cuda')))
            stack.enter_context(patch.object(c,'resource_limits',return_value=limits))
            stack.enter_context(patch.object(c,'vram_budget',return_value=2*1024**3))
            stack.enter_context(patch.object(c,'environment',return_value={'fixture':True}))
            stack.enter_context(patch.object(c,'script_hashes',return_value={'fixture':'synthetic'}))
            for method in ['synchronize','reset_peak_memory_stats','empty_cache']:
                stack.enter_context(patch.object(torch.cuda,method))
            stack.enter_context(patch.object(torch.cuda,'get_device_properties',return_value=argparse.Namespace(total_memory=4*1024**3)))
            for method in ['max_memory_reserved','max_memory_allocated']:
                stack.enter_context(patch.object(torch.cuda,method,return_value=1024**3))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            yield args,work,p,data

    def test_profile_actual_control_flow_calibrates_then_times_finite_updates(self):
        class Image:
            def to(self,*args,**kwargs):return torch.ones(1)
        class ToyAdapter:
            def __init__(self,*args):
                self.model=torch.nn.Linear(1,1,bias=False);self.calls=0
                def first_overflow(gradient):
                    self.calls+=1
                    return torch.full_like(gradient,float('inf')) if self.calls==1 else gradient
                self.model.weight.register_hook(first_overflow)
            def optimizer(self,spec):return torch.optim.SGD(self.model.parameters(),lr=spec['lr'])
            def loss(self,images,targets,*args):
                loss=self.model(images).sum();return loss,{'toy_loss':loss.detach()}
        original_scaler=torch.amp.GradScaler
        import itertools
        with self.profile_cpu_fixture() as (args,work,p,data),contextlib.ExitStack() as stack:
            stack.enter_context(patch('model_adapters.Adapter',ToyAdapter))
            stack.enter_context(patch.object(c,'MineDataset',return_value=argparse.Namespace(pixels={})))
            stack.enter_context(patch.object(c,'make_loader',side_effect=lambda *a,**k:[(Image(),[]) for _ in range(40)]))
            stack.enter_context(patch.object(torch,'autocast',side_effect=lambda *a,**k:contextlib.nullcontext()))
            stack.enter_context(patch.object(torch.amp,'GradScaler',side_effect=lambda *a,**k:original_scaler('cpu',**k)))
            stack.enter_context(patch.object(a.time,'perf_counter',side_effect=itertools.count()))
            a.profile(args)
            report=c.read_json(next((work/'profiling').glob('batch_*.json')))
            self.assertEqual(len(report['results']),3)
            for row in report['results']:
                self.assertEqual(row['status'],'ok');self.assertEqual(row['AMP_skipped_groups'],1)
                self.assertTrue(row['finite_gradients']);self.assertGreater(row['images'],0)
                self.assertTrue(row['diagnostics']['updates'][0]['skipped'])
                self.assertAlmostEqual(row['diagnostics']['learning_rates'][0],.01/3)

    def test_full_confirmation_resource_fallback_and_completed_reuse(self):
        with self.profile_cpu_fixture() as (args,work,p,data):
            args.stage='confirm';p['models']['rtdetr_l']['microbatch']=4
            p['target_batch']=4
            calls=[]
            def synthetic_train(destination,q,*values,**kwargs):
                calls.append(q['models']['rtdetr_l']['microbatch'])
                if calls[-1]==4:raise MemoryError('synthetic shortage')
                run=destination/'runs/rtdetr_l_Aboth_seed42'
                c.write_json(run/'history.json',[{'epoch_seconds':3.},{'epoch_seconds':2.}])
                (run/'last_resume.pt').write_bytes(b'synthetic')
                c.write_json(run/'status.json',{'status':'completed','image_visits':4,'accounted_wall_seconds':5.,
                    'artifacts':c.artifact_hashes(run,['history.json','last_resume.pt'])})
            with patch.object(c,'train_one',side_effect=synthetic_train):
                a.profile(args);a.profile(args)
            self.assertEqual(calls,[4,2])
            self.assertEqual(c.read_json(work/'protocol.json')['models']['rtdetr_l']['microbatch'],2)
            reports=[c.read_json(path) for path in (work/'profiling').glob('confirm_*.json')]
            self.assertTrue(any(report.get('resource_fallbacks') for report in reports))
            self.assertTrue(all(report['identity']['protocol']==c.digest(p) for report in reports))

    def test_profile_amp_overflow_skips_and_recovers(self):
        parameter=torch.nn.Parameter(torch.tensor([1.]))
        optimizer=torch.optim.SGD([parameter],lr=.1)
        scaler=torch.amp.GradScaler('cpu',init_scale=128.)
        scaler.scale(parameter.sum()).backward()
        parameter.grad.fill_(float('inf'))
        first=a.profile_optimizer_step(scaler,optimizer,[parameter],10.,True)
        self.assertTrue(first['skipped']);self.assertEqual(first['scale_after'],64.)
        self.assertEqual(parameter.item(),1.);self.assertIsNone(parameter.grad)
        scaler.scale(parameter.sum()).backward()
        second=a.profile_optimizer_step(scaler,optimizer,[parameter],10.,True)
        self.assertFalse(second['skipped']);self.assertTrue(np.isfinite(second['gradient_norm']))
        self.assertAlmostEqual(parameter.item(),.9,places=6)

    def test_profile_nonamp_nonfinite_is_not_hidden(self):
        parameter=torch.nn.Parameter(torch.tensor([1.]))
        optimizer=torch.optim.SGD([parameter],lr=.1)
        scaler=torch.amp.GradScaler('cpu',enabled=False)
        parameter.sum().backward();parameter.grad.fill_(float('inf'))
        with self.assertRaises(FloatingPointError):
            a.profile_optimizer_step(scaler,optimizer,[parameter],10.,False)
        self.assertEqual(parameter.item(),1.)

    def test_early_stop_before120_and_warmup_lr_matches(self):
        p={'warmup_epochs':3,'min_lr_ratio':.01,
           'plateau':{'factor':.5,'patience':15,'cooldown':20,'threshold':.001},
           'early_stop':{'enabled':True,'min_epoch':0,'patience':30,'lr_drop_grace':10}}
        parameter=torch.nn.Parameter(torch.ones(1));opt=torch.optim.SGD([parameter],lr=.01)
        schedule=c.AdaptiveSchedule(opt,p)
        self.assertAlmostEqual(schedule.begin(1)[0],.01/3)
        stopped=None
        for epoch in range(1,121):
            schedule.begin(epoch)
            if schedule.end(epoch,.5,max(0,epoch-1)):
                stopped=epoch;break
        self.assertEqual(stopped,31)
        self.assertGreaterEqual(stopped-schedule.last_drop,10)

    def test_resource_fallback_terminates_and_keeps_effective_batch(self):
        spec={'microbatch':8,'eval_batch':8,'workers':4,'val_workers':2,'ram_cache':True,'lr':.01}
        seen=[]
        while spec is not None:
            self.assertEqual(32%spec['microbatch'],0);self.assertEqual(spec['lr'],.01)
            self.assertNotIn(c.digest(spec),seen);seen.append(c.digest(spec))
            last=spec;spec=c.smaller_runtime(spec)
            self.assertLess(len(seen),12)
        self.assertEqual(last['microbatch'],1);self.assertEqual(last['eval_batch'],1)
        self.assertEqual(last['workers'],0);self.assertFalse(last['ram_cache'])

    def test_resource_classification_does_not_mask_code_errors(self):
        self.assertTrue(c.is_resource_error(MemoryError('fixture')))
        self.assertTrue(c.is_resource_error(OSError(28,'fixture')))
        self.assertTrue(c.is_resource_error(RuntimeError('[WinError 1455] paging file is too small')))
        self.assertFalse(c.is_resource_error(ValueError('shape mismatch')))
        self.assertFalse(c.is_resource_error(RuntimeError('DataLoader worker exited unexpectedly')))

    def test_cli_and_imported_helpers_share_resource_exception(self):
        import ast,types
        tree=ast.parse(Path(c.__file__).read_text(encoding='utf-8-sig'))
        alias=next(node for node in tree.body if isinstance(node,ast.If) and 'sys.modules.setdefault' in ast.unparse(node))
        definitions=[node for node in tree.body if isinstance(node,(ast.ClassDef,ast.FunctionDef)) and node.name in ['ResourceUnavailableError','is_resource_error']]
        main=types.ModuleType('__main__');main.__dict__.update(sys=sys,torch=torch)
        original=sys.modules.pop('experiment')
        try:
            with patch.dict(sys.modules,{'__main__':main}):
                exec(compile(ast.Module(body=[alias]+definitions,type_ignores=[]),'<entrypoint-fixture>','exec'),main.__dict__)
                imported=sys.modules['experiment']
                self.assertIs(imported,main)
                self.assertTrue(main.is_resource_error(imported.ResourceUnavailableError('fixture')))
        finally:sys.modules['experiment']=original

    def test_local_migration_preserves_old_protocol_and_rejects_frozen(self):
        with tempfile.TemporaryDirectory() as tmp:
            work=Path(tmp);records,p=fixture();data={'records':records,'fingerprint':c.digest(records)}
            p.update(data_fingerprint=data['fingerprint'],runtime={},early_stop={'min_epoch':120,'patience':80})
            c.write_json(work/'protocol.json',p);c.write_json(work/'dataset.json',data)
            c.write_json(work/'location.json',{'dataset_root':tmp})
            with contextlib.redirect_stdout(io.StringIO()):c.migrate_local(argparse.Namespace(work=tmp))
            now=c.read_json(work/'protocol.json')
            self.assertEqual(now['early_stop']['min_epoch'],0);self.assertEqual(now['early_stop']['patience'],30)
            old=list((work/'migrations').glob('*/protocol_before.json'))
            self.assertEqual(len(old),1);self.assertEqual(c.read_json(old[0]),p)
            c.write_json(work/'frozen.json',{})
            with self.assertRaises(ValueError):c.migrate_local(argparse.Namespace(work=tmp))

    def test_continue_resumes_gates_without_starting_formal_training(self):
        with tempfile.TemporaryDirectory() as tmp:
            work=Path(tmp);records,p=fixture();data={'records':records,'fingerprint':c.digest(records)}
            p.update(data_fingerprint=data['fingerprint'])
            c.write_json(work/'protocol.json',p);c.write_json(work/'dataset.json',data)
            c.write_json(work/'location.json',{'dataset_root':tmp});c.write_json(work/'assets/assets.json',{})
            args=argparse.Namespace(work=tmp,device='cuda:0')
            with patch.object(c,'migrate_local'),patch.object(c,'environment',return_value={'fixture':True}),contextlib.redirect_stdout(io.StringIO()):
                with patch.object(c.subprocess,'run',side_effect=[argparse.Namespace(returncode=0),argparse.Namespace(returncode=1)]) as process:
                    with self.assertRaises(RuntimeError):c.continue_local(args)
                    self.assertEqual(process.call_count,2)
                self.assertEqual(c.read_json(work/'continue_state.json')['completed'],['loader'])
                with patch.object(c.subprocess,'run',return_value=argparse.Namespace(returncode=0)) as process:
                    c.continue_local(args)
                    self.assertEqual(process.call_count,7)
                    for call in process.call_args_list:self.assertNotIn('train',call.args[0])
                with patch.object(c.subprocess,'run') as process:
                    c.continue_local(args);process.assert_not_called()

    @unittest.skipUnless(torch.cuda.is_available(), "Requires the intended CUDA GPU")
    def test_cuda_allocator_rejects_shared_memory_oversubscription(self):
        device=torch.device('cuda:0')
        original=torch.cuda.get_per_process_memory_fraction(device)
        try:
            p={'runtime':{'vram_fraction':.85,'vram_reserve_gib':1.,'cpu_threads':2}}
            c.setup_device(str(device),p)
            self.assertLessEqual(torch.cuda.get_per_process_memory_fraction(device),.85)
            total=torch.cuda.get_device_properties(device).total_memory
            with self.assertRaises(torch.cuda.OutOfMemoryError):
                torch.empty(int(total*.9),dtype=torch.uint8,device=device)
        finally:
            torch.cuda.empty_cache()
            torch.cuda.set_per_process_memory_fraction(original,device)

    def test_runtime_budget_uses_full_matrix_and_rejects_missing_models(self):
        rows=c.estimate_scenarios({name:1. for name in c.MODEL_IDS})
        self.assertAlmostEqual(rows[0]['all_108_runs_hours'],.9)
        self.assertAlmostEqual(rows[0]['A0_27_runs_hours'],.225)
        self.assertEqual(rows[-1]['epochs_per_run'],1000)
        with_setup=c.estimate_scenarios({name:1. for name in c.MODEL_IDS},startup_seconds={name:10. for name in c.MODEL_IDS})
        self.assertAlmostEqual(with_setup[0]['all_108_runs_hours']-rows[0]['all_108_runs_hours'],.3)
        self.assertAlmostEqual(with_setup[0]['all_108_runs_hours'],12*with_setup[0]['first_seed_A0_9_runs_hours'])
        with self.assertRaises(ValueError):c.estimate_scenarios({'yolo26n':1.})

    def test_local_defaults_and_ram_guard(self):
        limits=c.resource_limits()
        self.assertGreater(limits['available_ram_bytes'],0)
        self.assertGreater(limits['total_ram_bytes'],0)
        with tempfile.TemporaryDirectory() as tmp:
            records,p=fixture();root=Path(tmp)
            ds=c.MineDataset(root,records,96)
            with patch.object(c,'resource_limits',return_value={'available_ram_bytes':2*1024**3}):
                with self.assertRaises(MemoryError):ds.preload()

    def test_validation_receipt_rejects_changed_protocol(self):
        records,p=fixture();data={'fingerprint':c.digest(records)}
        with tempfile.TemporaryDirectory() as tmp:
            work=Path(tmp);(work/'assets').mkdir();c.write_json(work/'assets/assets.json',{'fixture':True})
            c.write_json(work/'proof.json',{'passed':True})
            c.write_json(work/'ready.json',{'identity':c.readiness_identity(work,p,data),
                'evidence':{'proof.json':c.sha(work/'proof.json')}})
            c.verify_ready(work,p,data)
            p['size']=640
            with self.assertRaises(ValueError):c.verify_ready(work,p,data)

    def test_packed_loss_logging_keeps_all_native_scalars_and_precision(self):
        values={"half":torch.tensor(1.5,dtype=torch.float16),"single":torch.tensor([.123],dtype=torch.float32),
                "double":torch.tensor(1/3,dtype=torch.float64)}
        actual=c.reduced_loss_values(values)
        self.assertEqual(actual,{k:float(v) for k,v in values.items()})
        self.assertEqual(c.reduced_loss_values({}),{})

    def test_uint8_transport_preserves_normalized_values(self):
        from model_adapters import Adapter
        packed=torch.arange(256,dtype=torch.uint8).reshape(1,1,16,16).repeat(1,3,1,1)
        expected=packed.float()/255
        torch.testing.assert_close(Adapter.prepare_images(packed),expected,rtol=0,atol=0)
        if torch.cuda.is_available():
            # CUDA scalar division and CPU division round differently at <=1 ULP.
            # The uint8 pixels themselves are exact; no photometric change occurs.
            torch.testing.assert_close(Adapter.prepare_images(packed.cuda()).cpu(),expected,rtol=0,atol=2**-24)

    def test_small_shared_memory_rejects_unsafe_queue_but_workers0_works(self):
        records,p=fixture();ds=c.MineDataset('.',records,640,uint8_ipc=True)
        self.assertEqual(c.shm_estimate(8,4,640,uint8_ipc=False),4*c.shm_estimate(8,4,640,uint8_ipc=True))
        with patch.object(c,"resource_limits",return_value={"shm_free_bytes":64*1024**2}):
            with self.assertRaises(RuntimeError):c.make_loader(ds,8,4)
            loader=c.make_loader(ds,8,0,persistent=True)
            self.assertFalse(loader.persistent_workers)

    def test_validation_loader_reuse_preserves_ids_and_uint8(self):
        from model_adapters import Adapter
        class Predict:
            name='fixture'
            def predict(self,images,model=None):
                self_outer.assertEqual(images.dtype,torch.uint8)
                normalized=Adapter.prepare_images(images)
                return [{"boxes":normalized.new_empty((0,4)),"scores":normalized.new_empty(0),
                         "labels":torch.empty(0,dtype=torch.long)} for _ in images]
        self_outer=self
        records,p=fixture();p.update(models={"fixture":{"eval_batch":3,"val_workers":2}},
            loader={"uint8_ipc":True,"persistent_workers":True,"ram_cache":False})
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for i,r in enumerate(records):Image.fromarray(np.full((40,80,3),20+i,np.uint8)).save(root/r["image"])
            loader=a.evaluation_loader(root,records,p,'fixture')
            values=[a.infer_dataset(Predict(),None,root,records,p,torch.device('cpu'),loader=loader) for _ in range(2)]
            self.assertEqual(values[0],values[1]);self.assertEqual([v['image_id'] for v in values[0]],[r['id'] for r in records])
            del loader

    def test_adaptive_cap_independence_resume_and_floor(self):
        def simulate(cap, resume_at=None):
            p={"epochs":cap,"warmup_epochs":3,"min_lr_ratio":.01,
               "plateau":{"factor":.5,"patience":15,"cooldown":20,"threshold":.001},
               "early_stop":{"enabled":True,"min_epoch":300,"patience":80,"lr_drop_grace":20}}
            model=torch.nn.Linear(1,1)
            optimizer=torch.optim.SGD(model.parameters(),lr=.01)
            schedule=c.AdaptiveSchedule(optimizer,p)
            rows=[];bad=0;best=-1.
            for epoch in range(1,cap+1):
                used=schedule.begin(epoch);score=.5
                if score>best+.001:best=score;bad=0
                else:bad+=1
                stop=schedule.end(epoch,score,bad)
                rows.append((used,schedule.get_last_lr(),schedule.last_drop,stop))
                if epoch==resume_at:
                    state=copy.deepcopy(schedule.state_dict());opt=copy.deepcopy(optimizer.state_dict())
                    optimizer=torch.optim.SGD(model.parameters(),lr=.01)
                    schedule=c.AdaptiveSchedule(optimizer,p)
                    optimizer.load_state_dict(opt);schedule.load_state_dict(state)
                if stop:break
            return rows
        a=simulate(1000);self.assertEqual(a,simulate(2000));self.assertEqual(a,simulate(1000,73))
        self.assertEqual(len(a),300);self.assertAlmostEqual(a[-1][1][0],.0001)
        self.assertLess(a[-1][2],280)  # floor attempts cannot continually reset grace

    def test_base_choice_band_constraints_and_extra_data(self):
        values=[{"model":"yolo26n","mean_val_AP50_95":.700,"median_latency_ms":3.},
                {"model":"rtdetr_l","mean_val_AP50_95":.704,"median_latency_ms":9.},
                {"model":"rfdetr_s","mean_val_AP50_95":.715,"median_latency_ms":12.}]
        config={"ap_tolerance":.005,"max_latency_ms":10.}
        self.assertEqual(c.choose_base(values,config),"yolo26n")
        config["max_latency_ms"]=None
        self.assertEqual(c.choose_base(values,config),"rfdetr_s")
        config["max_latency_ms"]=1.
        with self.assertRaises(RuntimeError):c.choose_base(values,config)

    def test_persistent_workers_receive_epoch_and_ram_cache_is_exact(self):
        records,p=fixture()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for i,r in enumerate(records):Image.fromarray(np.full((40,80,3),30+i*10,np.uint8)).save(root/r["image"])
            schedule=c.make_schedule(records,p,42)
            ds=c.MineDataset(root,records,p["size"],"Aon",schedule)
            direct={e:[ds[(e,i)][0] for i in range(len(records))] for e in [0,1]}
            ds.preload()
            sampler=c.EpochSampler();loader=c.make_loader(ds,2,2,sampler,42,persistent=True)
            for e in [0,1]:
                sampler.set_epoch(e,range(len(records)))
                values=torch.cat([images for images,targets in loader])
                torch.testing.assert_close(values,torch.stack(direct[e]),rtol=0,atol=0)
            del loader

    def test_complete_matrix_selection_uses_selected_model_and_locks_a0(self):
        p={"seeds":[17,42,2026],"base_selection":{"ap_tolerance":.005,"max_latency_ms":None}}
        with tempfile.TemporaryDirectory() as tmp:
            work=Path(tmp)
            for model in c.MODEL_IDS:
                for seed in p["seeds"]:
                    for arm in c.ARMS:
                        run=work/"runs"/f"{model}_{arm}_seed{seed}";run.mkdir(parents=True)
                        (run/"best.pt").write_bytes(run.name.encode())
                        score=(.8 if model=="rfdetr_s" else .6)+(.04 if arm=="Aon" else .01 if arm=="Aboth" else 0.)
                        if model=="yolo26n" and arm=="Aboth":score=.99
                        c.write_json(run/"val_metrics.json",{"AP50_95":score,"operating_point":{"threshold":.5}})
                        c.write_json(run/"status.json",{"status":"completed","study":"fixture","model":model,
                            "arm":arm,"seed":seed,"best_sha256":c.sha(run/"best.pt"),
                            "artifacts":c.artifact_hashes(run,["best.pt","val_metrics.json"])})
                        c.write_json(run/"benchmark.json",{"identity":{"study":"fixture","precision":"FP32",
                            "weight_sha256":c.sha(run/"best.pt")},"median_ms":5.})
            base=c.base_selection_value(work,p,"fixture")
            self.assertEqual(base["selected_base_model"],"rfdetr_s")
            c.write_json(work/"base_selection.json",base)
            chosen=c.selection_value(work,p,"fixture")
            self.assertEqual(chosen["selected_common_arm"],"Aon")
            self.assertEqual(len(chosen["runs"]),108)
            victim=work/"runs/yolov8n_Aoff_seed17/status.json"
            original=victim.read_bytes();victim.unlink()
            with self.assertRaises(FileNotFoundError):c.selection_value(work,p,"fixture")
            victim.write_bytes(original)
            benchmark=work/"runs/rfdetr_s_A0_seed17/benchmark.json"
            b=c.read_json(benchmark);b["median_ms"]=6.;c.write_json(benchmark,b)
            with self.assertRaises(ValueError):c.selection_value(work,p,"fixture")

    def test_letterbox_roundtrip(self):
        for width, height in [(640, 360), (333, 777), (915, 313)]:
            rgb = np.zeros((height, width, 3), np.uint8)
            boxes = np.array([[.1*width, .1*height, .2*width, .2*height]])
            image, transformed, geometry = c.letterbox(rgb, boxes, 640)
            self.assertEqual(image.shape, (640,640,3))
            np.testing.assert_allclose(c.undo_boxes(transformed, geometry), boxes, atol=2e-4)
            if width == 640: np.testing.assert_allclose(transformed, [[64,176,128,212]], atol=1e-4)
        _, boxes, _ = c.letterbox(np.zeros((40,80,3),np.uint8), [], 640)
        self.assertEqual(boxes.shape, (0,4))

    def test_schedule_pairing_and_budget(self):
        records, protocol = fixture()
        x, y = c.make_schedule(records, protocol, 42), c.make_schedule(records, protocol, 42)
        for key in x: np.testing.assert_array_equal(x[key], y[key])
        for epoch in range(4):
            self.assertEqual(len(set(x["order"][epoch])), 10)
            self.assertEqual(int(x["mask"][epoch,:6].sum()), 3)
            self.assertEqual(int(x["mask"][epoch,6:].sum()), 2)
        self.assertFalse(np.array_equal(x["on_value"][0],x["on_value"][1]))
        z = c.make_schedule(records, protocol, 17)
        self.assertFalse(np.array_equal(x["off_value"],z["off_value"]))

    def test_fixed_png_and_two_stage(self):
        records, protocol = fixture()
        schedule = c.make_schedule(records, protocol, 42)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); cache=root/"cache"; (cache/"images").mkdir(parents=True)
            rng=np.random.default_rng(1)
            raw=rng.integers(0,256,(40,80,3),dtype=np.uint8)
            for i,r in enumerate(records):
                Image.fromarray(raw).save(root/r["image"])
                offline=c.photo(raw,schedule["off_op"][i],schedule["off_value"][i])
                Image.fromarray(offline).save(cache/"images"/(str(r["id"])+".png"))
                np.testing.assert_array_equal(np.array(Image.open(cache/"images"/(str(r["id"])+".png"))),offline)
            for i,r in enumerate(records):
                outputs={arm:c.MineDataset(root,records,96,arm,schedule,cache,0)[i] for arm in c.ARMS}
                for arm in c.ARMS:
                    torch.testing.assert_close(outputs[arm][1]["boxes"], outputs["A0"][1]["boxes"])
                    self.assertEqual(outputs[arm][1]["labels"].tolist(),[b[0] for b in r["boxes"]])
                if not schedule["mask"][0,i]:
                    for arm in c.ARMS: torch.testing.assert_close(outputs[arm][0],outputs["A0"][0])
                else:
                    off=c.photo(raw,schedule["off_op"][i],schedule["off_value"][i])
                    both=c.photo(off,schedule["on_op"][0,i],schedule["on_value"][0,i])
                    expected,_,_=c.letterbox(both,[],96)
                    torch.testing.assert_close(outputs["Aboth"][0],torch.from_numpy(expected.transpose(2,0,1).copy()).float()/255)

    def test_perfect_and_wrong_class_coco(self):
        records,protocol=fixture()
        records[0]["boxes"]=[[0,5.,5.,25.,25.]]
        records[1]["boxes"]=[[1,5.,5.,25.,25.]]
        records=records[:2]
        predictions=[{"image_id":r["id"],"boxes":[r["boxes"][0][1:]],"labels":[r["boxes"][0][0]],"scores":[.99]} for r in records]
        metrics,_=a.evaluate_predictions(records,predictions,protocol,extended=True)
        self.assertAlmostEqual(metrics["AP50_95"],1.0)
        self.assertEqual(metrics["operating_point"]["TP"],[1,1,0,0,0])
        self.assertAlmostEqual(metrics["operating_point"]["macro_F1"],1.)
        wrong=copy.deepcopy(predictions); wrong[0]["labels"]=[4]; wrong[1]["labels"]=[4]
        metrics,_=a.evaluate_predictions(records,wrong,protocol)
        self.assertEqual(metrics["AP50_95"],0.)

    def test_empty_detections_and_background_false_alarm(self):
        records,protocol=fixture()
        records=records[:2]
        empty=[{"image_id":r["id"],"boxes":[],"labels":[],"scores":[]} for r in records]
        metric,_=a.evaluate_predictions(records,empty,protocol,extended=True)
        self.assertEqual(metric["AP50_95"],0.)
        empty[0].update(boxes=[[1.,1.,9.,9.]],labels=[0],scores=[.8])
        point,_=a.threshold_metrics(records,empty,[],fixed=.5)
        self.assertEqual(point["background_FPR"],1.)

    def test_actual_partial_accumulation_and_resume(self):
        def run(epochs,checkpoint=None):
            c.seed_all(9)
            model=torch.nn.Linear(2,1)
            opt=torch.optim.AdamW(model.parameters(),lr=.03)
            sched=torch.optim.lr_scheduler.StepLR(opt,step_size=1,gamma=.8)
            history=[]; start=0
            if checkpoint is not None:
                model.load_state_dict(checkpoint["model"]);opt.load_state_dict(checkpoint["optimizer"])
                sched.load_state_dict(checkpoint["scheduler"]);c.restore_rng(checkpoint["rng"])
                history=copy.deepcopy(checkpoint["history"]);start=len(history)
            x=torch.arange(22,dtype=torch.float32).reshape(11,2)/10
            y=x.sum(1,keepdim=True)
            for epoch in range(start,epochs):
                order=c.stable_rng("fixture",epoch).permutation(11)
                opt.zero_grad()
                for step,first in enumerate(range(0,11,2)):
                    ids=order[first:first+2]
                    group_start=(step//2)*4
                    group_n=min(4,11-group_start)
                    ((model(x[ids])-y[ids]).square().mean()*len(ids)/group_n).backward()
                    if (step+1)%2==0:
                        opt.step();opt.zero_grad()
                sched.step();history.append(order.tolist())
            return {"model":copy.deepcopy(model.state_dict()),"optimizer":copy.deepcopy(opt.state_dict()),
                    "scheduler":sched.state_dict(),"rng":c.rng_state(),"history":history}
        continuous=run(3);resumed=run(3,run(1))
        for key in continuous["model"]:torch.testing.assert_close(continuous["model"][key],resumed["model"][key],rtol=0,atol=0)
        self.assertEqual(continuous["history"],resumed["history"])

    def test_real_training_entrypoint_rolls_back_partial_epoch(self):
        class ToyAdapter:
            def __init__(self,*args,**kwargs):
                self.model=torch.nn.Sequential(torch.nn.AdaptiveAvgPool2d(1),torch.nn.Flatten(),
                                                torch.nn.Linear(3,1),torch.nn.Dropout(.2))
                self.load_report={"fixture":True};self.updates=0
            def optimizer(self,spec):return torch.optim.AdamW(self.model.parameters(),lr=.03)
            def loss(self,images,targets,epoch=0,step=0):
                value=(self.model(images).flatten()-torch.tensor([len(t["labels"]) for t in targets])).square().mean()
                return value,{"toy_loss":value.detach()}
            def epoch_end(self):self.updates+=1
            def loss_state(self):return {"updates":self.updates}
            def restore_loss_state(self,state):self.updates=state["updates"]
        def perfect(adapter,model,root,records,*args,**kwargs):
            return [{"image_id":r["id"],"boxes":[b[1:] for b in r["boxes"]],"scores":[.9]*len(r["boxes"]),
                     "labels":[b[0] for b in r["boxes"]]} for r in records]
        records,p=fixture();p.update(epochs=3,target_batch=4,workers=0,amp=False,ema=True,warmup_epochs=1,
             min_lr_ratio=.01,clip_grad=10.,checkpoint_milestones=[],
             models={"yolo26n":{"microbatch":2,"lr":.03,"optimizer":"AdamW","weight_decay":0.}},
             early_stop={"enabled":False,"min_delta":.0001,"patience":10,"min_epoch":1,"lr_drop_grace":0})
        val=[{**r,"id":r["id"]+100,"split":"val"} for r in records]
        data={"records":records+val}
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/"data";root.mkdir()
            for i,r in enumerate(records):Image.fromarray(np.full((40,80,3),20+i*10,np.uint8)).save(root/r["image"])
            schedule=c.make_schedule(records,p,42)
            workdirs=[Path(tmp)/"continuous",Path(tmp)/"resumed",Path(tmp)/"safe_stop"]
            for work in workdirs:
                folder=work/"augmentation/seed42";(folder/"images").mkdir(parents=True)
                np.savez_compressed(folder/"schedule.npz",**schedule)
                for i,r in enumerate(records):
                    raw=np.array(Image.open(root/r["image"]))
                    Image.fromarray(c.photo(raw,schedule["off_op"][i],schedule["off_value"][i])).save(folder/"images"/(str(r["id"])+".png"))
            calls=[0]
            def interrupted(*args,**kwargs):
                calls[0]+=1
                if calls[0]==2:raise KeyboardInterrupt("simulated partial second epoch")
                return perfect(*args,**kwargs)
            with patch.object(c,"Adapter",ToyAdapter),contextlib.redirect_stdout(io.StringIO()):
                with patch.object(a,"infer_dataset",perfect):
                    c.train_one(workdirs[0],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                with patch.object(a,"infer_dataset",interrupted):
                    with self.assertRaises(KeyboardInterrupt):
                        c.train_one(workdirs[1],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                # Simulate a noncommitted best-artifact publication. Resume must
                # repair it from the last atomic checkpoint, not trust the files.
                a.save_predictions(workdirs[1]/"runs/yolo26n_Aboth_seed42/val_predictions.jsonl.gz",[])
                with patch.object(a,"infer_dataset",perfect):
                    c.train_one(workdirs[1],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                    c.write_json(workdirs[2]/"stop.request.json",{"requested":True})
                    with self.assertRaises(KeyboardInterrupt):
                        c.train_one(workdirs[2],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                    committed=torch.load(workdirs[2]/"runs/yolo26n_Aboth_seed42/last_resume.pt",weights_only=False)
                    self.assertEqual(committed["next_epoch"],1)
                    self.assertFalse(committed["early_stopped"])
                    self.assertEqual(c.read_json(workdirs[2]/"runs/yolo26n_Aboth_seed42/status.json")["status"],"interrupted")
                    (workdirs[2]/"stop.request.json").unlink()
                    c.train_one(workdirs[2],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
            states=[torch.load(w/"runs/yolo26n_Aboth_seed42/last_resume.pt",weights_only=False) for w in workdirs]
            for state in states[1:]:
                for kind in ["model","ema","best_model"]:
                    for key in states[0][kind]:torch.testing.assert_close(states[0][kind][key],state[kind][key],rtol=0,atol=0)
            for key in ["next_epoch","updates","image_visits","criterion","best_epoch"]:self.assertEqual(states[0][key],states[1][key])
            self.assertEqual(states[1]["next_epoch"],3)
            self.assertEqual(states[1]["image_visits"],30)
            self.assertEqual(states[1]["updates"],9)
            self.assertTrue(a.read_predictions(workdirs[1]/"runs/yolo26n_Aboth_seed42/val_predictions.jsonl.gz"))
            # Interrupt after committing the terminal early-stop checkpoint and
            # before publishing status. Recovery must not train an extra epoch.
            p["early_stop"].update(enabled=True,patience=1,min_epoch=1)
            earlydirs=[Path(tmp)/"early_continuous",Path(tmp)/"early_resumed"]
            for work in earlydirs:
                folder=work/"augmentation/seed42";(folder/"images").mkdir(parents=True)
                np.savez_compressed(folder/"schedule.npz",**schedule)
                for i,r in enumerate(records):
                    raw=np.array(Image.open(root/r["image"]))
                    Image.fromarray(c.photo(raw,schedule["off_op"][i],schedule["off_value"][i])).save(folder/"images"/(str(r["id"])+".png"))
            original_save=c.save_checkpoint
            def stop_after_commit(path,value):
                original_save(path,value)
                if path.name=="last_resume.pt" and value["next_epoch"]==2:raise KeyboardInterrupt("after terminal commit")
            with patch.object(c,"Adapter",ToyAdapter),patch.object(a,"infer_dataset",perfect),contextlib.redirect_stdout(io.StringIO()):
                c.train_one(earlydirs[0],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                with patch.object(c,"save_checkpoint",stop_after_commit):
                    with self.assertRaises(KeyboardInterrupt):c.train_one(earlydirs[1],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
                c.train_one(earlydirs[1],p,data,root,"fixture","yolo26n","Aboth",42,torch.device("cpu"))
            for work in earlydirs:
                state=c.read_json(work/"runs/yolo26n_Aboth_seed42/status.json")
                self.assertEqual(state["epoch"],2)
                self.assertEqual(state["stop_reason"],"predeclared_early_stopping")

    def test_completion_manifest_needs_all_artifacts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);c.write_json(root/"test_metrics.json",{"AP50_95":1.})
            c.save_npz(root/"test_curves.npz",x=np.array([1,2]))
            c.write_json(root/"test_manifest.json",{"identity":{"study":"fixture"},
                "artifacts":c.artifact_hashes(root,["test_metrics.json","test_curves.npz"])})
            self.assertTrue(c.manifest_valid(root,"test_manifest.json",{"study":"fixture"}))
            (root/"test_curves.npz").unlink()
            self.assertFalse(c.manifest_valid(root,"test_manifest.json",{"study":"fixture"}))

    def test_stored_annotation_mutation_is_rejected(self):
        records,p=fixture();fingerprint=c.digest(records)
        with tempfile.TemporaryDirectory() as tmp:
            work=Path(tmp)
            c.write_json(work/"protocol.json",{"data_fingerprint":fingerprint})
            c.write_json(work/"dataset.json",{"records":records,"fingerprint":fingerprint})
            c.write_json(work/"location.json",{"dataset_root":tmp})
            c.load_work(work)
            records[0]["split"]="test"
            c.write_json(work/"dataset.json",{"records":records,"fingerprint":fingerprint})
            with self.assertRaises(ValueError):c.load_work(work)


def native_check(work_path, device_name):
    """Actual nine-model training/resume API check; NEVER formal accuracy data."""
    source,p,data,root=c.load_work(work_path)
    source_protocol_digest=c.digest(p)
    check_id=c.digest({"scripts":c.script_hashes(),"protocol":p,"dataset":data["fingerprint"],
                       "environment":c.environment(),"assets_manifest":c.sha(source/"assets/assets.json")})[:12]
    work=source/"engineering_checks_NOT_formal"/check_id
    work.mkdir(parents=True,exist_ok=True)
    os.environ["YOLO_CONFIG_DIR"]=str(source/"library_config")
    Path(os.environ["YOLO_CONFIG_DIR"]).mkdir(parents=True,exist_ok=True)
    os.environ["YOLO_AUTOINSTALL"]="false"
    def select(split,n):
        values=[]
        for light in ["day","night"]:
            for cls in range(6):
                group=[r for r in data["records"] if r["split"]==split and r["light"]==light and (
                    not r["boxes"] if cls==5 else any(b[0]==cls for b in r["boxes"]))]
                for r in group[:n]:
                    if r["id"] not in {x["id"] for x in values}:values.append(r)
        return sorted(values,key=lambda r:r["id"])
    train,val=select("train",2),select("val",1)
    small={"records":train+val}
    p=copy.deepcopy(p);p.update(epochs=2,workers=0,target_batch=8,warmup_epochs=1,checkpoint_milestones=[1,2])
    for spec in p["models"].values():spec["microbatch"]=min(2,spec["microbatch"])
    cache=work/"augmentation/seed42";(cache/"images").mkdir(parents=True,exist_ok=True)
    schedule=c.make_schedule(train,p,42);c.save_npz(cache/"schedule.npz",**schedule)
    for i,r in enumerate(train):
        with Image.open(root/r["image"]) as im:rgb=np.array(im.convert("RGB"))
        Image.fromarray(c.photo(rgb,schedule["off_op"][i],schedule["off_value"][i])).save(cache/"images"/(str(r["id"])+".png"))
    original_adapter,original_save=c.Adapter,c.save_checkpoint
    # Read existing official assets directly; avoid symlinks or duplicated weights.
    def from_existing_assets(name,unused_assets,*args,**kwargs):
        return original_adapter(name,source/"assets",*args,**kwargs)
    c.Adapter=from_existing_assets
    device=c.setup_device(device_name)
    try:
        for name in c.active_models(source):
            run=work/"runs"/f"{name}_Aboth_seed42"
            if (run/"status.json").exists() and c.read_json(run/"status.json")["status"]=="completed":continue
            def interrupt_after_committed_epoch(path,value):
                original_save(path,value)
                if path.name=="last_resume.pt" and value["next_epoch"]==1:
                    raise KeyboardInterrupt("ENGINEERING CHECK: after first committed epoch")
            c.save_checkpoint=interrupt_after_committed_epoch
            try:
                try:c.train_one(work,p,small,root,"ENGINEERING_MINI_NOT_FORMAL",name,"Aboth",42,device)
                except KeyboardInterrupt:pass
                finally:c.save_checkpoint=original_save
                c.train_one(work,p,small,root,"ENGINEERING_MINI_NOT_FORMAL",name,"Aboth",42,device)
            except Exception as exc:
                if not c.is_resource_error(exc):raise
                c.defer_model(source,name,exc,'native_resume_check');continue
            print("PASS native training + GPU resume; NOT formal accuracy data:",name,flush=True)
    finally:
        c.Adapter,c.save_checkpoint=original_adapter,original_save
    c.write_json(work/"verification.json",{"scope":"engineering only; never include in thesis results",
        "train_images":len(train),"val_images":len(val),"epochs":2,"models":c.active_models(source),
        "environment":c.environment(),"scripts":c.script_hashes(),"source_protocol_digest":source_protocol_digest})


if __name__=="__main__":
    if "--native" in sys.argv:
        parser=argparse.ArgumentParser(description="Optional real-model engineering/resume check; not accuracy training")
        parser.add_argument("--native",action="store_true")
        parser.add_argument("--work",required=True)
        parser.add_argument("--device",default="cuda:0")
        args=parser.parse_args();native_check(args.work,args.device)
    else:
        parser=argparse.ArgumentParser(add_help=False)
        parser.add_argument('--report-json')
        args,remaining=parser.parse_known_args()
        program=unittest.main(argv=[sys.argv[0]]+remaining,verbosity=2,exit=False)
        result=program.result
        if args.report_json:
            c.write_json(args.report_json,{'success':result.wasSuccessful(),'tests_run':result.testsRun,
                'failures':len(result.failures),'errors':len(result.errors),
                'scripts':c.script_hashes(),'environment':c.environment(),
                'scope':'engineering invariants; never formal accuracy data'})
        sys.exit(0 if result.wasSuccessful() else 1)

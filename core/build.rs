use std::collections::BTreeMap;
use std::fs;

use anki_proto_gen::{descriptors_path, get_services};
use inflections::Inflect;
use prost_reflect::DescriptorPool;

fn main() {
    let path = descriptors_path();
    println!("cargo:rerun-if-changed={}", path.display());
    let pool = DescriptorPool::decode(fs::read(path).unwrap().as_slice()).unwrap();
    let (_, services) = get_services(&pool);
    let mut routes = BTreeMap::new();
    for service in services {
        if matches!(
            service.name.as_str(),
            "BackendSyncService"
                | "BackendAnkiwebService"
                | "BackendAnkiHubService"
                | "BackendAnkidroidService"
                | "BackendFrontendService"
        ) {
            continue;
        }
        for method in service.all_methods() {
            assert!(routes
                .insert(method.name.to_camel_case(), [service.index, method.index])
                .is_none());
        }
    }
    fs::write(
        "../out/ts/lib/generated/rpc.json",
        serde_json::to_vec(&routes).unwrap(),
    )
    .unwrap();
}
